import { Platform } from "../index.js";
import { TizenCapabilities } from "./tizenCapabilities.js";
import { TizenPluginService } from "./tizenPluginService.js";

// App side of the self-update: services/tizen/app-update/app-update.cjs runs
// the work in the Plugin Service; this maps its answers to what the update
// dialog shows. Store builds are updated by the Samsung Store and never set
// the packaging flag.

const READINESS_TIMEOUT_MS = 15000;
const ACTION_TIMEOUT_MS = 10000;
// Above the service's own worst case: two package commands of 180 s each
// and a 30 s launch (app-update.cjs), so the app never gives up first.
const INSTALL_TIMEOUT_MS = 420000;
const CARRY_TIMEOUT_MS = 30000;
// What carry-put accepts: the data (app-update.cjs CARRY_MAX_BYTES) and the
// request body, in UTF-8 bytes (plugin-http.cjs APP_UPDATE_MAX_REQUEST_BYTES).
const CARRY_MAX_CHARS = 8 * 1024 * 1024;
const CARRY_MAX_REQUEST_BYTES = 9 * 1024 * 1024;
// The Plugin Service writes a new secret into the app's private data folder
// each time it starts (services/tizen/app-update/private-data.cjs), and
// /app-update answers only requests that carry it. The page reads that
// folder as tizen.filesystem's "wgt-private" root; no other package can.
const SERVICE_TOKEN_FILE = "wgt-private/app-update-token";
const SERVICE_TOKEN_HEADER = "X-Nuvio-Service-Token";

// Readiness check id -> what to tell the user when it fails.
export const TIZEN_APP_UPDATE_CHECK_KEYS = Object.freeze({
  service: "update_tizen_check_service",
  // No answer at all, as while the Plugin Service restarts: worth a retry.
  "service-unreachable": "update_tizen_check_service_unreachable",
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
  // The package does not name the repository it updates from.
  NO_UPDATE_SOURCE: "update_installer_required",
  NOT_NEWER: "update_latest_version",
  // The release has no Tizen package: retrying cannot help.
  NO_TIZEN_ASSET: "update_installer_required",
  // GitHub could not describe the release, and the app's listing had no size.
  RELEASE_UNVERIFIED: DOWNLOAD,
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
  // sdbd answered but stopped mid-command: Developer Mode is on.
  SDB_CLOSED: "update_tizen_error_lost",
  SDB_TIMEOUT: "update_tizen_error_lost",
  CARRY_INVALID: INSTALL,
  CARRY_MISSING: INSTALL,
  // App side: the saved data does not fit in what carry-put accepts.
  CARRY_TOO_LARGE: "update_tizen_error_carry_too_large",
  // App side: the service's secret cannot be read on this TV.
  TOKEN_UNREADABLE: "update_tizen_check_service",
  // Plugin Service (plugin-http.cjs): the secret was missing or stale twice.
  TOKEN_REJECTED: "update_tizen_check_service",
  INSTALL_BUSY: "update_tizen_installing",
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

const TIZEN_PACKAGE_PATTERN = /^NuvioTV-Tizen-.+\.wgt$/;

// What the app's release listing says about the Tizen package ({ size,
// sha256 }), which the service checks a download against when it cannot ask
// GitHub itself.
export function knownTizenAsset(update) {
  const asset = (update?.assets || []).find((item) => TIZEN_PACKAGE_PATTERN.test(item?.name));
  return asset?.size ? { size: asset.size, sha256: asset.sha256 || null } : null;
}

// The TV's address on its active connection, for the sign-in QR code.
function tvAddress() {
  try {
    return String(globalThis.webapis?.network?.getIp?.() || "") || null;
  } catch (_) {
    return null;
  }
}

function errorCodeOf(error) {
  return String(error?.result?.errorCode || error?.code || "LOST");
}

// The secret's text, or null. FileHandle (openFile) where the TV has it,
// the older File API otherwise.
export function readServiceToken(filesystem = globalThis.tizen?.filesystem) {
  const text = (value) => String(value || "").trim() || null;
  return new Promise((resolve) => {
    try {
      if (typeof filesystem.openFile === "function") {
        const handle = filesystem.openFile(SERVICE_TOKEN_FILE, "r");
        try {
          resolve(text(handle.readString()));
        } finally {
          handle.close();
        }
        return;
      }
      filesystem.resolve(
        SERVICE_TOKEN_FILE,
        (file) =>
          file.readAsText(
            (value) => resolve(text(value)),
            () => resolve(null)
          ),
        () => resolve(null),
        "r"
      );
    } catch (_) {
      resolve(null);
    }
  });
}

let serviceToken = null;

// The secret is first read once the service has started (and written a new
// one). A 401 means the service started again since: read it once more.
async function call(action, payload = {}, timeoutMs = ACTION_TIMEOUT_MS) {
  const send = () =>
    TizenPluginService.request(
      "app-update",
      { action, ...payload },
      { timeoutMs, headers: serviceToken ? { [SERVICE_TOKEN_HEADER]: serviceToken } : null }
    );
  if (!serviceToken) {
    await TizenPluginService.ensureStarted();
    serviceToken = await readServiceToken();
  }
  try {
    return await send();
  } catch (error) {
    if (error?.status !== 401) throw error;
    serviceToken = await readServiceToken();
    if (!serviceToken) {
      throw Object.assign(new Error("The update service's secret cannot be read"), {
        result: { returnValue: false, errorCode: "TOKEN_UNREADABLE" }
      });
    }
    return send();
  }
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
    } catch (error) {
      // An error the service answered with is a limit of this TV; no answer
      // at all may pass.
      const id = error?.result ? "service" : "service-unreachable";
      return { ready: false, mode: null, checks: [{ id, ok: false }], identity: null };
    }
  },

  // Resolves { jobId, state, mode } or rejects with an Error carrying `code`
  // and, for NOT_READY, the failing `check`. `known` is knownTizenAsset().
  async start(tag, { confirmReplace = false, known = null } = {}) {
    try {
      return await call("start", {
        tag: String(tag || ""),
        confirmReplace,
        ...(known ? { known } : {})
      });
    } catch (error) {
      throw Object.assign(new Error(error?.message || "Update failed"), {
        code: errorCodeOf(error),
        check: error?.result?.check || null
      });
    }
  },

  // { state, step, mode, progress (0..1 or null), errorCode, errorKey,
  // answered }; answered is false when the service gave no answer at all.
  async status(jobId) {
    let result;
    let answered = true;
    try {
      result = await call("status", { jobId });
    } catch (error) {
      answered = Boolean(error?.result);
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
      errorKey: errorCode ? errorKeyFor(errorCode) : null,
      answered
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
  // `strings` are the Updater page's texts in the app's language. Rejects
  // with `code`, and `answered` false when the service gave no answer.
  async install(jobId, strings) {
    try {
      return await call("install", { jobId, strings }, INSTALL_TIMEOUT_MS);
    } catch (error) {
      throw Object.assign(new Error(error?.message || "Install failed"), {
        code: errorCodeOf(error),
        answered: Boolean(error?.result)
      });
    }
  },

  // The Nuvio Updater's result of the last install ({ tag, ok, code }), once.
  // Rejects when the service does not answer.
  async takeResult() {
    const result = await call("result-take");
    return result.result || null;
  },

  // Saves the data for the staged replace job `jobId`. Rejects with code
  // CARRY_TOO_LARGE before sending data the service would refuse.
  async putCarry(jobId, data) {
    const payload = { jobId: String(jobId || ""), data };
    const bodyBytes = new TextEncoder().encode(
      JSON.stringify({ action: "carry-put", ...payload })
    ).length;
    if (data.length > CARRY_MAX_CHARS || bodyBytes > CARRY_MAX_REQUEST_BYTES) {
      throw Object.assign(new Error("Saved data is too large to carry"), {
        code: "CARRY_TOO_LARGE"
      });
    }
    await call("carry-put", payload, CARRY_TIMEOUT_MS);
  },

  // Opens the phone sign-in that creates a signing identity for this TV.
  // `strings` are the phone page's texts in the app's language.
  async beginIdentity(strings, { makeKeys = makeSigningKeys } = {}) {
    const address = tvAddress();
    const payload = address ? { strings, address } : { strings };
    const first = await identityCall("identity-begin", payload);
    if (first.errorCode !== "KEYS_NEEDED") return first;
    const keys = await makeKeys();
    if (!keys) return identityState({ state: "failed", errorCode: "KEYGEN_UNAVAILABLE" });
    return identityCall("identity-begin", { ...payload, keys });
  },

  identityStatus() {
    return identityCall("identity-status");
  },

  cancelIdentity() {
    return identityCall("identity-cancel");
  },

  // The carried data or null. Rejects when the service has not answered
  // within waitMs, which includes starting it.
  async takeCarry({ waitMs = CARRY_TIMEOUT_MS } = {}) {
    let timer = null;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Carry not answered in time")), waitMs);
    });
    try {
      const result = await Promise.race([call("carry-take", {}, CARRY_TIMEOUT_MS), timeout]);
      return typeof result.data === "string" ? result.data : null;
    } finally {
      clearTimeout(timer);
    }
  }
};
