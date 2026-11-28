import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { checkReadiness, certificateDeviceIds } = require(
  path.join(rootDir, "services", "tizen", "app-update", "readiness.cjs")
);

// A DER subject alternative name URI ([6] IA5String).
const san = (value) => Buffer.concat([Buffer.from([0x86, value.length]), Buffer.from(value)]);

const identity = (source = "nuvio", matchesInstalled = true, leaf = Buffer.from("leaf")) => ({
  source,
  matchesInstalled,
  problems: [],
  identity: { author: { chain: [Buffer.from("a")] }, distributor: { chain: [leaf] } }
});

function deps(overrides = {}) {
  return {
    getDeviceInfo: (callback) =>
      callback(null, { developerMode: "1", developerIP: "127.0.0.1", ...overrides.device }),
    sdbShell: (command, options, callback) =>
      overrides.sdbError
        ? callback(Object.assign(new Error("refused"), { code: overrides.sdbError }))
        : callback(null, "\n" + (overrides.duid || "ABCDEF123456XYZ") + "\n"),
    findIdentity: () => ("identity" in overrides ? overrides.identity : identity()),
    readInstalledAuthorCert: () => Buffer.from("a")
  };
}

function run(options) {
  return new Promise((resolve) =>
    checkReadiness(options, (error, result) => {
      assert.equal(error, null);
      resolve(result);
    })
  );
}

const states = (result) => Object.fromEntries(result.checks.map((check) => [check.id, check.ok]));

test("all good", async () => {
  const result = await run(deps());
  assert.equal(result.ready, true);
  assert.equal(result.mode, "update");
  assert.equal(result.duid, "ABCDEF123456XYZ");
  assert.deepEqual(states(result), {
    "developer-mode": true,
    "developer-ip": true,
    sdbd: true,
    identity: true,
    "identity-device": null,
    "identity-matches": true
  });
});

test("developer mode off fails and marks the checks that depend on it skipped", async () => {
  const result = await run(deps({ device: { developerMode: "0" } }));
  assert.equal(result.ready, false);
  assert.equal(result.mode, null);
  assert.deepEqual(states(result), {
    "developer-mode": false,
    "developer-ip": null,
    sdbd: null,
    identity: true,
    "identity-device": null,
    "identity-matches": true
  });
});

test("device info unavailable counts as developer mode off", async () => {
  const options = deps();
  options.getDeviceInfo = (callback) => callback(new Error("ECONNREFUSED"));
  const result = await run(options);
  assert.equal(states(result)["developer-mode"], false);
});

test("developer ip 1.0.0.127 counts as loopback", async () => {
  const result = await run(deps({ device: { developerIP: "1.0.0.127" } }));
  assert.equal(states(result)["developer-ip"], true);
  const pc = await run(deps({ device: { developerIP: "192.0.2.18" } }));
  assert.equal(states(pc)["developer-ip"], false);
  assert.equal(states(pc).sdbd, null);
  assert.equal(pc.ready, false);
});

test("sdbd refused", async () => {
  const result = await run(deps({ sdbError: "SDB_UNREACHABLE" }));
  assert.equal(states(result).sdbd, false);
  assert.equal(result.ready, false);
});

test("no identity", async () => {
  const result = await run(
    deps({ identity: { source: null, identity: null, matchesInstalled: null, problems: [] } })
  );
  assert.equal(states(result).identity, false);
  assert.equal(states(result)["identity-matches"], null);
  assert.equal(result.ready, false);
});

test("an identity that did not sign the installed app means a one-time reinstall", async () => {
  const result = await run(deps({ identity: identity("tizenbrew", false) }));
  assert.equal(states(result)["identity-matches"], false);
  assert.equal(result.ready, true);
  assert.equal(result.mode, "replace");
  assert.deepEqual(result.identity, {
    source: "tizenbrew",
    matchesInstalled: false,
    problems: []
  });
});

test("an unknown installed certificate still tries a normal update", async () => {
  const result = await run(deps({ identity: identity("nuvio", null) }));
  assert.equal(result.mode, "update");
  assert.equal(states(result)["identity-matches"], null);
});

test("a certificate made for another TV fails", async () => {
  const leaf = Buffer.concat([
    san("URN:tizen:packageid="),
    san("URN:tizen:deviceid=OTHERTV0001"),
    san("URN:tizen:deviceid=OTHERTV0002")
  ]);
  const result = await run(deps({ identity: identity("nuvio", true, leaf) }));
  assert.equal(states(result)["identity-device"], false);
  assert.equal(result.ready, false);
  const own = san("URN:tizen:deviceid=ABCDEF123456XYZ");
  const ok = await run(deps({ identity: identity("nuvio", true, own) }));
  assert.equal(states(ok)["identity-device"], true);
});

test("device ids are read from a certificate", () => {
  assert.deepEqual(
    certificateDeviceIds(
      Buffer.concat([Buffer.from([0x30, 0x10]), san("URN:tizen:deviceid=ABC123/+="), san("URN:x")])
    ),
    ["ABC123/+="]
  );
});

test("duid is parsed from getduid output", async () => {
  const result = await run(deps({ duid: "  QWERTY0987  " }));
  assert.equal(result.duid, "QWERTY0987");
});
