import { Platform } from "../index.js";
import { TizenCapabilities } from "./tizenCapabilities.js";
import { TizenPluginService } from "./tizenPluginService.js";

// App side of the self-update: services/tizen/app-update/app-update.cjs runs
// the work in the Plugin Service; this maps its answers to what the update
// dialog shows. Store builds are updated by the Samsung Store and never set
// the packaging flag.

const READINESS_TIMEOUT_MS = 15000;
const ACTION_TIMEOUT_MS = 10000;
const INSTALL_TIMEOUT_MS = 240000;
const CARRY_TIMEOUT_MS = 30000;

// Readiness check id -> what to tell the user when it fails.
export const TIZEN_APP_UPDATE_CHECK_KEYS = Object.freeze({
  service: "update_tizen_check_service",
  "developer-mode": "update_tizen_check_developer_mode",
  "developer-ip": "update_tizen_check_developer_ip",
  sdbd: "update_tizen_check_sdbd",
  identity: "update_tizen_check_identity",
  "identity-device": "update_tizen_check_identity_device",
  "identity-matches": "update_tizen_check_identity_mismatch"
});

const DAMAGED = "update_tizen_error_damaged";
const DOWNLOAD = "update_error_download_failed";
const INSTALL = "update_tizen_error_install";

// Service error code -> message key. Every code in app-update.cjs
// ERROR_CODES has an entry (tizenAppUpdate.test.mjs keeps them in step).
export const TIZEN_APP_UPDATE_ERROR_KEYS = Object.freeze({
  NOT_READY: "update_tizen_check_service",
  REPLACE_NOT_CONFIRMED: "update_tizen_check_identity_mismatch",
  NO_RELEASE: DOWNLOAD,
  NOT_NEWER: "update_latest_version",
  NO_TIZEN_ASSET: DAMAGED,
  REDIRECT_BLOCKED: DOWNLOAD,
  DOWNLOAD_FAILED: DOWNLOAD,
  DIGEST_MISMATCH: DAMAGED,
  NO_SPACE: "update_tizen_error_no_space",
  DAMAGED_PACKAGE: DAMAGED,
  WRONG_PACKAGE: "update_tizen_error_wrong_package",
  WRONG_VERSION: DAMAGED,
  MISSING_SERVICES: DAMAGED,
  SIGN_FAILED: INSTALL,
  INSTALL_FAILED: INSTALL,
  INSTALL_REFUSED_AUTHOR: "update_tizen_check_identity_mismatch",
  INSTALL_REFUSED_CERT: INSTALL,
  INSTALL_REFUSED_PLATFORM: INSTALL,
  INSTALL_STAGING_FAILED: "update_tizen_error_no_space",
  SDB_UNREACHABLE: "update_tizen_check_sdbd",
  SDB_CLOSED: "update_tizen_check_sdbd",
  SDB_TIMEOUT: "update_tizen_check_sdbd",
  CARRY_INVALID: INSTALL,
  CANCELLED: null,
  LOST: "update_tizen_error_lost"
});

export function errorKeyFor(code) {
  if (Object.prototype.hasOwnProperty.call(TIZEN_APP_UPDATE_ERROR_KEYS, code)) {
    return TIZEN_APP_UPDATE_ERROR_KEYS[code];
  }
  return INSTALL;
}

export function firstFailedCheck(checks = []) {
  return checks.find((check) => check.ok === false && check.id !== "identity-matches") || null;
}

function errorCodeOf(error) {
  return String(error?.result?.errorCode || error?.code || "LOST");
}

async function call(action, payload = {}, timeoutMs = ACTION_TIMEOUT_MS) {
  return TizenPluginService.request("app-update", { action, ...payload }, { timeoutMs });
}

function toBase64(buffer) {
  let binary = "";
  new Uint8Array(buffer).forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return globalThis.btoa(binary);
}

// Two RSA-2048 key pairs for a TV whose service runtime cannot make them
// (see sign-in.cjs KEYS_NEEDED), or null when WebCrypto cannot either.
export async function makeSigningKeys(subtle = globalThis.crypto?.subtle) {
  if (!subtle?.generateKey) return null;
  async function pair() {
    const keys = await subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256"
      },
      true,
      ["sign", "verify"]
    );
    const privateKey = toBase64(await subtle.exportKey("pkcs8", keys.privateKey));
    return {
      privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${privateKey.replace(/(.{64})/g, "$1\n").replace(/\n$/, "")}\n-----END PRIVATE KEY-----\n`,
      publicKeyDer: toBase64(await subtle.exportKey("spki", keys.publicKey))
    };
  }
  try {
    return { author: await pair(), distributor: await pair() };
  } catch (_) {
    return null;
  }
}

// { state, phoneUrl, email, errorCode } of the Samsung sign-in.
function identityState(result) {
  return {
    state: String(result?.state || "failed"),
    phoneUrl: result?.phoneUrl || null,
    email: result?.email || null,
    errorCode: result?.errorCode || null
  };
}

async function identityCall(action, payload) {
  try {
    return identityState(await call(action, payload));
  } catch (error) {
    return identityState({ state: "failed", errorCode: errorCodeOf(error) });
  }
}

export const TizenAppUpdate = {
  isEnabled() {
    return (
      Platform.isTizen() &&
      globalThis.__NUVIO_TIZEN_SELF_UPDATE_ENABLED__ === true &&
      TizenCapabilities.canUsePlugins()
    );
  },

  // { ready, mode: "update"|"replace"|null, checks: [{ id, ok }], identity }
  async readiness() {
    try {
      const result = await call("readiness", {}, READINESS_TIMEOUT_MS);
      return {
        ready: Boolean(result.ready),
        mode: result.mode || null,
        checks: Array.isArray(result.checks) ? result.checks : [],
        identity: result.identity || null
      };
    } catch (_) {
      return { ready: false, mode: null, checks: [{ id: "service", ok: false }], identity: null };
    }
  },

  // Resolves { jobId, state, mode } or rejects with an Error carrying `code`
  // and, for NOT_READY, the failing `check`.
  async start(tag, { confirmReplace = false } = {}) {
    try {
      return await call("start", { tag: String(tag || ""), confirmReplace });
    } catch (error) {
      throw Object.assign(new Error(error?.message || "Update failed"), {
        code: errorCodeOf(error),
        check: error?.result?.check || null
      });
    }
  },

  // { state, step, progress (0..1 or null), errorCode, errorKey }
  async status(jobId) {
    let result;
    try {
      result = await call("status", { jobId });
    } catch (_) {
      result = { state: "lost", errorCode: "LOST" };
    }
    const total = Number(result.totalBytes) || 0;
    const received = Number(result.receivedBytes) || 0;
    const errorCode = result.errorCode || null;
    return {
      state: String(result.state || "lost"),
      step: result.step || null,
      mode: result.mode || null,
      progress: total > 0 ? Math.max(0, Math.min(1, received / total)) : null,
      errorCode,
      errorKey: errorCode ? errorKeyFor(errorCode) : null
    };
  },

  async cancel(jobId) {
    try {
      const result = await call("cancel", { jobId });
      return Boolean(result.cancelled);
    } catch (_) {
      return false;
    }
  },

  // Starts the Nuvio Updater; the TV then closes Nuvio to install the update.
  // `strings` are the Updater page's texts in the app's language.
  async install(jobId, strings) {
    try {
      return await call("install", { jobId, strings }, INSTALL_TIMEOUT_MS);
    } catch (error) {
      throw Object.assign(new Error(error?.message || "Install failed"), {
        code: errorCodeOf(error)
      });
    }
  },

  // The Nuvio Updater's result of the last install ({ tag, ok, code }), once.
  async takeResult() {
    try {
      const result = await call("result-take");
      return result.result || null;
    } catch (_) {
      return null;
    }
  },

  async putCarry(tag, data) {
    await call("carry-put", { tag: String(tag || ""), data }, CARRY_TIMEOUT_MS);
  },

  // Opens the phone sign-in that creates a signing identity for this TV.
  // `strings` are the phone page's texts in the app's language.
  async beginIdentity(strings, { makeKeys = makeSigningKeys } = {}) {
    const first = await identityCall("identity-begin", { strings });
    if (first.errorCode !== "KEYS_NEEDED") return first;
    const keys = await makeKeys();
    if (!keys) return identityState({ state: "failed", errorCode: "KEYGEN_UNAVAILABLE" });
    return identityCall("identity-begin", { strings, keys });
  },

  identityStatus() {
    return identityCall("identity-status");
  },

  cancelIdentity() {
    return identityCall("identity-cancel");
  },

  async takeCarry() {
    try {
      const result = await call("carry-take", {}, CARRY_TIMEOUT_MS);
      return typeof result.data === "string" ? result.data : null;
    } catch (_) {
      return null;
    }
  }
};
