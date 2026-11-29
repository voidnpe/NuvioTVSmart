import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const storageMap = new Map();
globalThis.localStorage = {
  getItem: (key) => (storageMap.has(String(key)) ? storageMap.get(String(key)) : null),
  setItem: (key, value) => storageMap.set(String(key), String(value)),
  removeItem: (key) => storageMap.delete(String(key))
};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  navigator: { language: "en-US", languages: ["en-US"] }
};
// The Plugin Service's secret in the app's private folder (wgt-private).
let tokenText = "TOKEN-1";
const tokenReads = [];
globalThis.tizen = {
  filesystem: {
    openFile(file, mode) {
      tokenReads.push(`${file} ${mode}`);
      if (tokenText === null) throw new Error("NotFoundError");
      return { readString: () => tokenText, close() {} };
    }
  }
};

const { Platform } = await import("../index.js");
const { TizenCapabilities } = await import("./tizenCapabilities.js");
const { TizenPluginService } = await import("./tizenPluginService.js");
const {
  TizenAppUpdate,
  errorKeyFor,
  firstFailedCheck,
  knownTizenAsset,
  makeSigningKeys,
  readServiceToken,
  TIZEN_APP_UPDATE_ERROR_KEYS
} = await import("./tizenAppUpdate.js");

const calls = [];
let answer = () => ({ returnValue: true });
TizenPluginService.ensureStarted = async () => {
  tokenReads.push("service started");
  return true;
};
TizenPluginService.request = async (method, payload, options) => {
  calls.push({ method, payload, options });
  return answer(payload);
};
Platform.isTizen = () => true;
TizenCapabilities.canUsePlugins = () => true;

test("enabled only on Tizen builds that package the self-update", () => {
  globalThis.__NUVIO_TIZEN_SELF_UPDATE_ENABLED__ = true;
  assert.equal(TizenAppUpdate.isEnabled(), true);
  globalThis.__NUVIO_TIZEN_SELF_UPDATE_ENABLED__ = false;
  assert.equal(TizenAppUpdate.isEnabled(), false);
  delete globalThis.__NUVIO_TIZEN_SELF_UPDATE_ENABLED__;
  assert.equal(TizenAppUpdate.isEnabled(), false);
});

test("readiness reports a service that cannot be reached as its own failed check", async () => {
  answer = () => {
    throw new TypeError("Failed to fetch");
  };
  assert.deepEqual(await TizenAppUpdate.readiness(), {
    ready: false,
    mode: null,
    checks: [{ id: "service-unreachable", ok: false }],
    identity: null
  });
  answer = () => {
    throw Object.assign(new Error("HTTP 500"), {
      result: { returnValue: false, errorCode: "NOT_READY" }
    });
  };
  assert.deepEqual((await TizenAppUpdate.readiness()).checks, [{ id: "service", ok: false }]);
  answer = () => ({
    returnValue: true,
    ready: true,
    mode: "replace",
    checks: [{ id: "developer-mode", ok: true }],
    identity: { source: "tizenbrew", matchesInstalled: false }
  });
  const ready = await TizenAppUpdate.readiness();
  assert.equal(ready.mode, "replace");
  assert.equal(calls.at(-1).payload.action, "readiness");
});

test("calls carry the service's secret, read again once after a 401", async () => {
  calls.length = 0;
  answer = () => ({ returnValue: true, state: "running" });
  await TizenAppUpdate.status("job-1");
  // The first call (the test above) started the service before reading
  // its secret: the service writes a new one when it starts.
  assert.deepEqual(tokenReads.slice(0, 2), ["service started", "wgt-private/app-update-token r"]);
  tokenReads.length = 0;
  await TizenAppUpdate.status("job-1");
  assert.deepEqual(tokenReads, [], "read once, then kept");
  assert.deepEqual(calls[1].options.headers, { "X-Nuvio-Service-Token": "TOKEN-1" });

  // The service started again and made a new secret.
  tokenText = "TOKEN-2";
  let refused = 0;
  answer = () => {
    if (calls.at(-1).options.headers["X-Nuvio-Service-Token"] !== "TOKEN-2") {
      refused += 1;
      throw Object.assign(new Error("HTTP 401"), {
        status: 401,
        result: { returnValue: false, errorCode: "TOKEN_REJECTED" }
      });
    }
    return { returnValue: true, jobId: "j", state: "running" };
  };
  assert.equal((await TizenAppUpdate.start("1.6.0")).jobId, "j");
  assert.equal(refused, 1);
  assert.deepEqual(tokenReads, ["wgt-private/app-update-token r"]);

  // Still refused after the fresh read: no third attempt.
  calls.length = 0;
  tokenText = "TOKEN-3";
  answer = () => {
    throw Object.assign(new Error("HTTP 401"), {
      status: 401,
      result: { returnValue: false, errorCode: "TOKEN_REJECTED" }
    });
  };
  await assert.rejects(TizenAppUpdate.start("1.6.0"), { code: "TOKEN_REJECTED" });
  assert.equal(calls.length, 2);
  assert.equal(errorKeyFor("TOKEN_REJECTED"), "update_tizen_check_service");
});

test("a TV where the page cannot read the secret is told it cannot update by itself", async () => {
  tokenText = null;
  answer = () => {
    throw Object.assign(new Error("HTTP 401"), {
      status: 401,
      result: { returnValue: false, errorCode: "TOKEN_REJECTED" }
    });
  };
  assert.deepEqual((await TizenAppUpdate.readiness()).checks, [{ id: "service", ok: false }]);
  await assert.rejects(TizenAppUpdate.start("1.6.0"), { code: "TOKEN_UNREADABLE" });
  assert.equal(errorKeyFor("TOKEN_UNREADABLE"), "update_tizen_check_service");
  tokenText = "TOKEN-1";
});

test("the secret is read with the older File API where openFile is missing", async () => {
  const legacy = {
    resolve(file, ok, fail, mode) {
      assert.equal(file, "wgt-private/app-update-token");
      assert.equal(mode, "r");
      ok({ readAsText: (done) => done("LEGACY-TOKEN\n") });
    }
  };
  assert.equal(await readServiceToken(legacy), "LEGACY-TOKEN");
  const missing = { resolve: (file, ok, fail) => fail(new Error("NotFoundError")) };
  assert.equal(await readServiceToken(missing), null);
  assert.equal(await readServiceToken(null), null);
});

test("status maps progress", async () => {
  answer = () => ({ state: "running", step: "download", receivedBytes: 25, totalBytes: 100 });
  const status = await TizenAppUpdate.status("job-1");
  assert.equal(status.progress, 0.25);
  assert.equal(status.errorKey, null);
  answer = () => ({ state: "running", step: "download", receivedBytes: 25, totalBytes: null });
  assert.equal((await TizenAppUpdate.status("job-1")).progress, null);
});

test("status lost maps to a retryable error", async () => {
  answer = () => {
    throw new TypeError("Failed to fetch");
  };
  const status = await TizenAppUpdate.status("job-1");
  assert.equal(status.state, "lost");
  assert.equal(status.errorKey, "update_tizen_error_lost");
  assert.equal(status.answered, false);
  answer = () => ({ returnValue: true, state: "lost", errorCode: "LOST" });
  assert.equal((await TizenAppUpdate.status("job-1")).answered, true);
});

test("an install the service refused is told apart from one it never answered", async () => {
  answer = () => {
    throw Object.assign(new Error("HTTP 409"), { result: { errorCode: "LOST" } });
  };
  await assert.rejects(TizenAppUpdate.install("job-1", {}), { code: "LOST", answered: true });
  answer = () => {
    throw new TypeError("Failed to fetch");
  };
  await assert.rejects(TizenAppUpdate.install("job-1", {}), { code: "LOST", answered: false });
});

test("start rejects with the service's code and failing check", async () => {
  answer = () => {
    throw Object.assign(new Error("HTTP 409"), {
      result: { returnValue: false, errorCode: "NOT_READY", check: "developer-ip" }
    });
  };
  await assert.rejects(TizenAppUpdate.start("1.6.0"), (error) => {
    assert.equal(error.code, "NOT_READY");
    assert.equal(error.check, "developer-ip");
    return true;
  });
  answer = (payload) => ({ returnValue: true, jobId: "j", state: "running", echo: payload });
  const started = await TizenAppUpdate.start("1.6.0", { confirmReplace: true });
  assert.deepEqual(started.echo, { action: "start", tag: "1.6.0", confirmReplace: true });
  const known = { size: 9, sha256: "ab".repeat(32) };
  const withKnown = await TizenAppUpdate.start("1.6.0", { known });
  assert.deepEqual(withKnown.echo, { action: "start", tag: "1.6.0", confirmReplace: false, known });
});

test("saved data the service would refuse is not sent", async () => {
  calls.length = 0;
  answer = () => ({ returnValue: true });
  await TizenAppUpdate.putCarry("job-1", "x".repeat(1000));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.jobId, "job-1");
  // Quotes are escaped in the request body, so the body outgrows the data.
  await assert.rejects(TizenAppUpdate.putCarry("job-1", '"'.repeat(5 * 1024 * 1024)), {
    code: "CARRY_TOO_LARGE"
  });
  await assert.rejects(TizenAppUpdate.putCarry("job-1", "x".repeat(8 * 1024 * 1024 + 1)), {
    code: "CARRY_TOO_LARGE"
  });
  assert.equal(calls.length, 1);
  assert.equal(errorKeyFor("CARRY_TOO_LARGE"), "update_tizen_error_carry_too_large");
});

test("taking the carry gives up after its wait, and an unanswered result rejects", async () => {
  answer = () => new Promise(() => {});
  await assert.rejects(TizenAppUpdate.takeCarry({ waitMs: 10 }), /not answered/);
  answer = () => ({ returnValue: true, data: "SNAPSHOT" });
  assert.equal(await TizenAppUpdate.takeCarry(), "SNAPSHOT");
  answer = () => {
    throw new TypeError("Failed to fetch");
  };
  await assert.rejects(TizenAppUpdate.takeResult());
});

test("the first failed check ignores the reinstall notice", () => {
  assert.deepEqual(
    firstFailedCheck([
      { id: "identity-matches", ok: false },
      { id: "sdbd", ok: false }
    ]),
    { id: "sdbd", ok: false }
  );
  assert.equal(firstFailedCheck([{ id: "identity-matches", ok: false }]), null);
});

test("every service error code has a message", () => {
  const source = readFileSync(
    new URL("../../../services/tizen/app-update/app-update.cjs", import.meta.url),
    "utf8"
  );
  const list = source.slice(
    source.indexOf("var ERROR_CODES = ["),
    source.indexOf("];", source.indexOf("var ERROR_CODES"))
  );
  const codes = [...list.matchAll(/"([A-Z_]+)"/g)].map((match) => match[1]);
  assert.ok(codes.length > 10);
  for (const code of codes) {
    assert.ok(Object.prototype.hasOwnProperty.call(TIZEN_APP_UPDATE_ERROR_KEYS, code), code);
  }
  assert.equal(errorKeyFor("SOMETHING_NEW"), "update_tizen_error_install");
  assert.equal(errorKeyFor("WRONG_PACKAGE"), "update_tizen_error_wrong_package");
  const strings = readFileSync(new URL("../../../res/values/strings.xml", import.meta.url), "utf8");
  for (const key of Object.values(TIZEN_APP_UPDATE_ERROR_KEYS).filter(Boolean)) {
    assert.ok(strings.includes(`name="${key}"`), key);
  }
});

test("the release keeps each package's name and size", async () => {
  const { parseLatestRelease } = await import("../../core/update/appUpdateService.js");
  const release = parseLatestRelease({
    tag_name: "1.6.0",
    name: "1.6.0",
    body: "Notes",
    assets: [
      { name: "NuvioTV-Tizen-1.6.0.wgt", size: 8915503, digest: "sha256:" + "AB".repeat(32) },
      { name: "NuvioTV-webOS-1.6.0.ipk", size: 8554882, digest: "md5:x" },
      { size: 3 }
    ]
  });
  assert.deepEqual(release.assets, [
    { name: "NuvioTV-Tizen-1.6.0.wgt", size: 8915503, sha256: "AB".repeat(32) },
    { name: "NuvioTV-webOS-1.6.0.ipk", size: 8554882, sha256: null }
  ]);
  assert.deepEqual(knownTizenAsset(release), { size: 8915503, sha256: "AB".repeat(32) });
  assert.equal(knownTizenAsset({ assets: [{ name: "NuvioTV-Tizen-1.6.0.wgt" }] }), null);
  assert.deepEqual(parseLatestRelease({ tag_name: "1.6.0" }).assets, []);
});

test("the certificate sign-in sends the phone page's strings", async () => {
  answer = () => ({
    returnValue: true,
    state: "waiting",
    phoneUrl: "http://192.0.2.10:2712/nuvio-sign-in/c0de"
  });
  const session = await TizenAppUpdate.beginIdentity({ title: "T" });
  assert.equal(session.state, "waiting");
  assert.equal(session.phoneUrl, "http://192.0.2.10:2712/nuvio-sign-in/c0de");
  assert.deepEqual(calls.at(-1).payload, { action: "identity-begin", strings: { title: "T" } });
});

test("the sign-in tells the service the TV's address on its active connection", async () => {
  answer = () => ({ returnValue: true, state: "waiting" });
  globalThis.webapis = { network: { getIp: () => "192.0.2.10" } };
  try {
    await TizenAppUpdate.beginIdentity({ title: "T" });
    assert.deepEqual(calls.at(-1).payload, {
      action: "identity-begin",
      strings: { title: "T" },
      address: "192.0.2.10"
    });
  } finally {
    delete globalThis.webapis;
  }
});

test("a TV that needs keys gets them from WebCrypto before the sign-in opens", async () => {
  answer = (payload) =>
    payload.keys
      ? { returnValue: true, state: "waiting", phoneUrl: "http://192.0.2.10:2712/x" }
      : Promise.reject(
          Object.assign(new Error("keys"), {
            result: { returnValue: false, errorCode: "KEYS_NEEDED" }
          })
        );
  const keys = { author: { privateKeyPem: "A" }, distributor: { privateKeyPem: "D" } };
  const session = await TizenAppUpdate.beginIdentity({}, { makeKeys: async () => keys });
  assert.equal(session.state, "waiting");
  assert.equal(calls.at(-1).payload.keys, keys);
  const without = await TizenAppUpdate.beginIdentity({}, { makeKeys: async () => null });
  assert.deepEqual(without, {
    state: "failed",
    phoneUrl: null,
    email: null,
    errorCode: "KEYGEN_UNAVAILABLE"
  });
});

test("an unreachable service ends the sign-in as failed", async () => {
  answer = () => {
    throw new TypeError("Failed to fetch");
  };
  assert.equal((await TizenAppUpdate.identityStatus()).state, "failed");
  assert.equal((await TizenAppUpdate.cancelIdentity()).errorCode, "LOST");
});

test("WebCrypto keys come out as a PKCS#8 PEM and an SPKI DER", async () => {
  const crypto = await import("node:crypto");
  const keys = await makeSigningKeys(crypto.webcrypto.subtle);
  const privateKey = crypto.createPrivateKey(keys.author.privateKeyPem);
  assert.equal(privateKey.asymmetricKeyDetails.modulusLength, 2048);
  const publicKey = crypto.createPublicKey({
    key: Buffer.from(keys.author.publicKeyDer, "base64"),
    format: "der",
    type: "spki"
  });
  const signature = crypto.sign("sha512", Buffer.from("csr"), privateKey);
  assert.ok(crypto.verify("sha512", Buffer.from("csr"), publicKey, signature));
  assert.equal(await makeSigningKeys({}), null);
});
