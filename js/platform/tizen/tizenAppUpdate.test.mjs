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

const { Platform } = await import("../index.js");
const { TizenCapabilities } = await import("./tizenCapabilities.js");
const { TizenPluginService } = await import("./tizenPluginService.js");
const {
  TizenAppUpdate,
  errorKeyFor,
  firstFailedCheck,
  makeSigningKeys,
  TIZEN_APP_UPDATE_ERROR_KEYS
} = await import("./tizenAppUpdate.js");

const calls = [];
let answer = () => ({ returnValue: true });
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
    checks: [{ id: "service", ok: false }],
    identity: null
  });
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
      { name: "NuvioTV-Tizen-1.6.0.wgt", size: 8915503 },
      { name: "NuvioTV-webOS-1.6.0.ipk", size: 8554882 },
      { size: 3 }
    ]
  });
  assert.deepEqual(release.assets, [
    { name: "NuvioTV-Tizen-1.6.0.wgt", size: 8915503 },
    { name: "NuvioTV-webOS-1.6.0.ipk", size: 8554882 }
  ]);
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
