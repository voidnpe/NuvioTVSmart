import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const storageMap = new Map();
globalThis.localStorage = {
  get length() {
    return storageMap.size;
  },
  key: (index) => [...storageMap.keys()][index] ?? null,
  getItem: (key) => (storageMap.has(String(key)) ? storageMap.get(String(key)) : null),
  setItem: (key, value) => storageMap.set(String(key), String(value)),
  removeItem: (key) => storageMap.delete(String(key))
};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  navigator: { language: "en-US", languages: ["en-US"] }
};

const { certificateView, createCertificateSession, phonePageStrings } =
  await import("./appUpdateCertificateDialog.js");
const { needsCertificate } = await import("./appUpdateReadinessDialog.js");
const require = createRequire(import.meta.url);

test("the QR code shows only while the TV waits for the phone", () => {
  assert.equal(certificateView({ state: "starting" }).showQr, false);
  const waiting = certificateView({ state: "waiting", phoneUrl: "http://192.0.2.10:2712/x" });
  assert.equal(waiting.showQr, true);
  assert.equal(waiting.textKey, "update_tizen_cert_waiting");
  assert.equal(waiting.polling, true);
  assert.deepEqual(waiting.buttons, ["cancel"]);
});

test("creating names the masked Samsung account", () => {
  const view = certificateView({ state: "creating", email: "n…@example.invalid" });
  assert.equal(view.tone, "busy");
  assert.equal(view.textKey, "update_tizen_cert_creating");
  assert.deepEqual(view.textArgs, ["n…@example.invalid"]);
  assert.equal(view.showQr, false);
});

test("done stops polling and closes", () => {
  const view = certificateView({ state: "done" });
  assert.equal(view.tone, "ok");
  assert.equal(view.polling, false);
  assert.deepEqual(view.buttons, ["done"]);
});

test("failures explain themselves and offer a retry when it can help", () => {
  assert.equal(certificateView({ state: "expired" }).textKey, "update_tizen_cert_expired");
  assert.equal(
    certificateView({ state: "failed", errorCode: "CERT_REFUSED" }).textKey,
    "update_tizen_cert_failed"
  );
  assert.equal(
    certificateView({ state: "failed", errorCode: "NO_NETWORK" }).textKey,
    "update_tizen_cert_no_network"
  );
  assert.deepEqual(certificateView({ state: "failed", errorCode: "PORT_BUSY" }).buttons, [
    "retry",
    "close"
  ]);
  // Only Samsung's own refusal reads as one.
  for (const [code, key] of [
    ["PORT_BUSY", "update_tizen_cert_port_busy"],
    ["CERT_REQUEST_FAILED", "update_tizen_cert_request_failed"],
    ["CERT_SAVE_FAILED", "update_tizen_cert_save_failed"],
    ["LOST", "update_tizen_check_service_unreachable"]
  ]) {
    assert.equal(certificateView({ state: "failed", errorCode: code }).textKey, key, code);
  }
  const unsupported = certificateView({ state: "failed", errorCode: "KEYGEN_UNAVAILABLE" });
  assert.equal(unsupported.textKey, "update_tizen_cert_unsupported");
  assert.deepEqual(unsupported.buttons, ["close"]);
});

test("the phone page gets every text the service knows, in the app's strings", () => {
  const strings = phonePageStrings((key) => key);
  const service = require("../../../services/tizen/app-update/sign-in.cjs");
  const page = service.createSignIn({ address: () => null });
  let answer = null;
  page.begin({ strings }, (status, body) => {
    answer = body;
  });
  assert.equal(answer.errorCode, "NO_NETWORK");
  const xml = readFileSync(new URL("../../../res/values/strings.xml", import.meta.url), "utf8");
  Object.values(strings).forEach((key) => assert.match(xml, new RegExp(`name="${key}"`)));
  assert.deepEqual(Object.keys(strings).sort(), service.PAGE_STRING_KEYS.slice().sort());
});

test("Create certificate is offered when no certificate fits this TV", () => {
  assert.equal(needsCertificate([{ id: "identity", ok: false }]), true);
  assert.equal(needsCertificate([{ id: "identity-device", ok: false }]), true);
  assert.equal(needsCertificate([{ id: "identity-matches", ok: false }]), false);
  assert.equal(needsCertificate([{ id: "identity", ok: true }]), false);
});

// A fake sign-in service and clock for createCertificateSession.
function follower(answers) {
  const shown = [];
  const cancels = [];
  const timers = [];
  const appUpdate = {
    beginIdentity: () => answers.begin(),
    identityStatus: async () => answers.status.shift(),
    cancelIdentity: async () => cancels.push(true)
  };
  const session = createCertificateSession({
    appUpdate,
    onSession: (value) => shown.push(value.state + (value.errorCode ? `:${value.errorCode}` : "")),
    schedule: (fn) => timers.push(fn),
    unschedule: () => {}
  });
  const tick = async () => {
    const fn = timers.shift();
    if (fn) await fn();
  };
  return { session, shown, cancels, timers, tick };
}

test("the dialog follows the phone until the certificate is ready", async () => {
  const f = follower({
    begin: async () => ({ state: "waiting", phoneUrl: "http://192.0.2.10:2712/x" }),
    status: [{ state: "waiting" }, { state: "creating", email: "n…@x" }, { state: "done" }]
  });
  await f.session.begin();
  await f.tick();
  await f.tick();
  await f.tick();
  assert.deepEqual(f.shown, ["starting", "waiting", "waiting", "creating", "done"]);
  assert.equal(f.timers.length, 0);
});

test("a few missed status calls do not end the sign-in", async () => {
  const lost = { state: "failed", errorCode: "LOST" };
  const f = follower({
    begin: async () => ({ state: "waiting" }),
    status: [lost, lost, { state: "creating" }, lost, lost, lost, lost]
  });
  await f.session.begin();
  for (let i = 0; i < 7; i += 1) await f.tick();
  assert.deepEqual(f.shown, ["starting", "waiting", "creating", "failed:LOST"]);
  // Given up on, the page is closed too.
  assert.equal(f.cancels.length, 1);
});

test("closing while the keys are made closes the page that opens after", async () => {
  let finishBegin;
  const f = follower({
    begin: () => new Promise((resolve) => (finishBegin = resolve)),
    status: []
  });
  const begun = f.session.begin();
  f.session.close({ cancel: true });
  finishBegin({ state: "waiting" });
  await begun;
  assert.deepEqual(f.shown, ["starting"]);
  assert.equal(f.cancels.length, 2);
  assert.equal(f.timers.length, 0);
});

test("Ambient Mode does not end a sign-in the user is doing on the phone", () => {
  const source = readFileSync(new URL("./appUpdateCertificateDialog.js", import.meta.url), "utf8");
  assert.match(source, /closesOnAmbient: false/);
});
