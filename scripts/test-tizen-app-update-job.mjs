import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appUpdatePath = path.join(rootDir, "services", "tizen", "app-update", "app-update.cjs");
const { createAppUpdate, ERROR_CODES } = require(appUpdatePath);

const CONFIG = `<?xml version="1.0" encoding="UTF-8"?>
<widget xmlns:tizen="http://tizen.org/ns/widgets" xmlns="http://www.w3.org/ns/widgets" id="https://nuvio.tv" version="1.5.0">
  <tizen:application id="NuvioTV001.NuvioTV" package="NuvioTV001" required_version="2.3"/>
</widget>`;

function readyResult(mode = "update") {
  return {
    ready: true,
    mode,
    checks: [{ id: "developer-mode", ok: true }],
    identity: { source: "nuvio", matchesInstalled: mode === "update", problems: [] }
  };
}

function setup(overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-job-"));
  const packageDir = path.join(dir, "package");
  mkdirSync(packageDir);
  writeFileSync(path.join(packageDir, "config.xml"), overrides.config || CONFIG);
  const commands = [];
  const downloads = [];
  let finishDownload = null;
  const deps = {
    packageDir,
    stagingDir: path.join(dir, "staging"),
    shareDir: path.join(dir, "share"),
    checkReadiness: (options, callback) => callback(null, overrides.readiness || readyResult()),
    resolveRelease: (options, callback) =>
      overrides.resolveError
        ? callback(overrides.resolveError)
        : callback(null, {
            tag: options.tag,
            version: "1.6.0",
            verifiedDigest: true,
            asset: { url: "https://github.com/x.wgt", size: 3, sha256: null }
          }),
    downloadAsset: (asset, dest, options, callback) => {
      downloads.push({ asset, dest, options });
      finishDownload = (error) => {
        if (!error) writeFileSync(dest, "WGT");
        callback(error || null);
      };
      options.signal.onabort = () =>
        callback(Object.assign(new Error("cancelled"), { code: "CANCELLED" }));
      options.onProgress(1, 3);
      if (!overrides.holdDownload) finishDownload();
    },
    findIdentity: () => ({ source: "nuvio", identity: { author: {}, distributor: {} } }),
    signWgt: (buffer) => Buffer.concat([buffer, Buffer.from("+SIGNED")]),
    verifyWgt: overrides.verify || (() => ({ ok: true, code: null })),
    buildHelperWgt: () => Buffer.from("HELPER"),
    sdb: {
      packageCommand(command, options, callback) {
        commands.push(command);
        const verb = command.split(" ")[1];
        const result = (overrides.sdbResults || {})[verb] || { ok: true, code: null };
        setImmediate(() => callback(null, result));
      }
    },
    updaterResultPath: path.join(dir, "updater-result.json"),
    now: () => (overrides.clock ? overrides.clock() : Date.now()),
    signIn: {
      begin: (payload, reply) => reply(200, { returnValue: true, state: "waiting", payload }),
      status: (payload, reply) => reply(200, { returnValue: true, state: "idle" }),
      cancel: (payload, reply) => reply(200, { returnValue: true, state: "cancelled" })
    }
  };
  const handle = createAppUpdate(deps);
  const call = (payload) =>
    new Promise((resolve) => handle(payload, (status, body) => resolve({ status, body })));
  return {
    dir,
    deps,
    call,
    commands,
    downloads,
    finishDownload: (error) => finishDownload(error),
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function settled(call, jobId, states) {
  for (let i = 0; i < 100; i += 1) {
    const { body } = await call({ action: "status", jobId });
    if (states.includes(body.state)) return body;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("job did not settle");
}

test("runs the steps in order and stages a signed package", async () => {
  const t = setup();
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    assert.equal(started.status, 200);
    const done = await settled(t.call, started.body.jobId, ["staged", "failed"]);
    assert.equal(done.state, "staged");
    assert.equal(done.mode, "update");
    assert.equal(done.receivedBytes, 1);
    assert.equal(done.totalBytes, 3);
    assert.equal(
      readFileSync(path.join(t.deps.stagingDir, "nuvio-update.wgt"), "utf8"),
      "WGT+SIGNED"
    );
  } finally {
    t.cleanup();
  }
});

test("one job at a time", async () => {
  const t = setup({ holdDownload: true });
  try {
    const first = await t.call({ action: "start", tag: "1.6.0" });
    const second = await t.call({ action: "start", tag: "1.6.0" });
    assert.equal(second.body.jobId, first.body.jobId);
    assert.equal(t.downloads.length, 1);
  } finally {
    t.cleanup();
  }
});

test("cancel before install stops the job; cancel after install starts is refused", async () => {
  const t = setup({ holdDownload: true });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    const cancelled = await t.call({ action: "cancel", jobId: started.body.jobId });
    assert.equal(cancelled.body.cancelled, true);
    const after = await t.call({ action: "status", jobId: started.body.jobId });
    assert.equal(after.body.state, "cancelled");
    assert.equal(after.body.errorCode, "CANCELLED");

    const again = await t.call({ action: "start", tag: "1.6.0" });
    t.finishDownload();
    await settled(t.call, again.body.jobId, ["staged"]);
    const installing = t.call({ action: "install", jobId: again.body.jobId, strings: {} });
    const refused = await t.call({ action: "cancel", jobId: again.body.jobId });
    assert.equal(refused.body.cancelled, false);
    assert.equal((await installing).body.state, "handed-off");
  } finally {
    t.cleanup();
  }
});

test("an unknown job is lost", async () => {
  const t = setup();
  try {
    const { body } = await t.call({ action: "status", jobId: "nope" });
    assert.equal(body.state, "lost");
    assert.equal(body.errorCode, "LOST");
  } finally {
    t.cleanup();
  }
});

test("a failure removes the staged file", async () => {
  const t = setup({ verify: () => ({ ok: false, code: "WRONG_VERSION" }) });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    const done = await settled(t.call, started.body.jobId, ["failed"]);
    assert.equal(done.errorCode, "WRONG_VERSION");
    assert.equal(existsSync(path.join(t.deps.stagingDir, "nuvio-update.wgt")), false);
  } finally {
    t.cleanup();
  }
});

test("start refuses when the TV is not ready, naming the first failing check", async () => {
  const t = setup({
    readiness: {
      ready: false,
      mode: null,
      checks: [
        { id: "developer-mode", ok: true },
        { id: "developer-ip", ok: false }
      ]
    }
  });
  try {
    const { status, body } = await t.call({ action: "start", tag: "1.6.0" });
    assert.equal(status, 409);
    assert.equal(body.errorCode, "NOT_READY");
    assert.equal(body.check, "developer-ip");
  } finally {
    t.cleanup();
  }
});

test("replace requires confirmReplace", async () => {
  const t = setup({ readiness: readyResult("replace") });
  try {
    const refused = await t.call({ action: "start", tag: "1.6.0" });
    assert.equal(refused.body.errorCode, "REPLACE_NOT_CONFIRMED");
    const started = await t.call({ action: "start", tag: "1.6.0", confirmReplace: true });
    const done = await settled(t.call, started.body.jobId, ["staged"]);
    assert.equal(done.mode, "replace");
  } finally {
    t.cleanup();
  }
});

test("install hands the update to the Nuvio Updater with a plan", async () => {
  const t = setup({ readiness: readyResult("replace") });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0", confirmReplace: true });
    await settled(t.call, started.body.jobId, ["staged"]);
    const { body } = await t.call({
      action: "install",
      jobId: started.body.jobId,
      strings: { title: "Nuvio wird aktualisiert" }
    });
    assert.equal(body.state, "handed-off");
    assert.deepEqual(t.commands, [
      "0 vd_appuninstall NuvioUpdtr",
      `0 vd_appinstall NuvioUpdtr ${t.deps.stagingDir}/nuvio-updater.wgt`,
      "0 was_execute NuvioUpdtr.Updater"
    ]);
    const plan = JSON.parse(readFileSync(path.join(t.deps.shareDir, "update-plan.json"), "utf8"));
    assert.deepEqual(plan, {
      mode: "replace",
      tag: "1.6.0",
      packageId: "NuvioTV001",
      appId: "NuvioTV001.NuvioTV",
      stagedPath: `${t.deps.stagingDir}/nuvio-update.wgt`,
      strings: { title: "Nuvio wird aktualisiert" }
    });
  } finally {
    t.cleanup();
  }
});

test("an Updater that does not start fails the job and drops the plan", async () => {
  const t = setup({ sdbResults: { was_execute: { ok: false, code: "INSTALL_FAILED" } } });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, started.body.jobId, ["staged"]);
    const { status, body } = await t.call({ action: "install", jobId: started.body.jobId });
    assert.equal(status, 500);
    assert.equal(body.errorCode, "INSTALL_FAILED");
    assert.equal(existsSync(path.join(t.deps.shareDir, "update-plan.json")), false);
  } finally {
    t.cleanup();
  }
});

test("an answer to was_execute cut short still hands the update off", async () => {
  // The Updater coming to the front pauses Nuvio's service mid-answer.
  const t = setup({
    sdbResults: {
      was_execute: {
        ok: false,
        code: "SDB_CLOSED",
        accepted: true,
        output: "launch app NuvioUpdtr.Updater\n"
      }
    }
  });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, started.body.jobId, ["staged"]);
    const { status, body } = await t.call({ action: "install", jobId: started.body.jobId });
    assert.equal(status, 200);
    assert.equal(body.state, "handed-off");
    assert.equal(existsSync(path.join(t.deps.shareDir, "update-plan.json")), true);
  } finally {
    t.cleanup();
  }
});

test("a launch failure the TV reports still fails the job", async () => {
  const t = setup({
    sdbResults: {
      was_execute: {
        ok: false,
        code: "INSTALL_FAILED",
        accepted: true,
        output: "launch app NuvioUpdtr.Updater\nlaunch failed: error -2\n"
      }
    }
  });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, started.body.jobId, ["staged"]);
    const { status } = await t.call({ action: "install", jobId: started.body.jobId });
    assert.equal(status, 500);
    assert.equal(existsSync(path.join(t.deps.shareDir, "update-plan.json")), false);
  } finally {
    t.cleanup();
  }
});

test("a refused Updater install fails the job with the TV's reason", async () => {
  const t = setup({
    sdbResults: { vd_appinstall: { ok: false, code: "INSTALL_REFUSED_CERT" } }
  });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, started.body.jobId, ["staged"]);
    const { status, body } = await t.call({ action: "install", jobId: started.body.jobId });
    assert.equal(status, 500);
    assert.equal(body.errorCode, "INSTALL_REFUSED_CERT");
  } finally {
    t.cleanup();
  }
});

test("result-take reads the Updater's result and finishes the plan", async () => {
  const t = setup();
  try {
    mkdirSync(t.deps.shareDir, { recursive: true });
    writeFileSync(path.join(t.deps.shareDir, "update-plan.json"), "{}");
    writeFileSync(
      t.deps.updaterResultPath,
      JSON.stringify({
        packageId: "NuvioTV001",
        tag: "1.6.0",
        ok: true,
        code: null,
        at: Date.now() - 1000
      })
    );
    const { body } = await t.call({ action: "result-take" });
    assert.equal(body.result.ok, true);
    assert.equal(body.result.tag, "1.6.0");
    assert.equal(existsSync(path.join(t.deps.shareDir, "update-plan.json")), false);
  } finally {
    t.cleanup();
  }
});

test("a result about another package is ignored", async () => {
  const t = setup();
  try {
    writeFileSync(
      t.deps.updaterResultPath,
      JSON.stringify({
        packageId: "NuvioTst01",
        tag: "1.5.0",
        ok: true,
        code: null,
        at: Date.now()
      })
    );
    assert.equal((await t.call({ action: "result-take" })).body.result, null);
  } finally {
    t.cleanup();
  }
});

test("a result from an earlier update is ignored", async () => {
  const t = setup();
  try {
    writeFileSync(
      t.deps.updaterResultPath,
      JSON.stringify({ tag: "1.5.0", ok: true, code: null, at: Date.now() - 2 * 3600 * 1000 })
    );
    assert.equal((await t.call({ action: "result-take" })).body.result, null);
  } finally {
    t.cleanup();
  }
});

test("carried data goes to the version it was saved for, once", async () => {
  const t = setup();
  try {
    assert.equal(
      (await t.call({ action: "carry-put", tag: "1.5.0", data: '{"a":"1"}' })).status,
      200
    );
    assert.equal((await t.call({ action: "carry-take" })).body.data, '{"a":"1"}');
    assert.equal((await t.call({ action: "carry-take" })).body.data, null);

    await t.call({ action: "carry-put", tag: "1.6.0", data: '{"a":"2"}' });
    assert.equal((await t.call({ action: "carry-take" })).body.data, null);
    assert.ok(existsSync(path.join(t.deps.shareDir, "carry.json")), "kept for the newer version");
  } finally {
    t.cleanup();
  }
});

test("expired carried data is deleted unread", async () => {
  const t = setup();
  try {
    mkdirSync(t.deps.shareDir, { recursive: true });
    writeFileSync(
      path.join(t.deps.shareDir, "carry.json"),
      JSON.stringify({ version: "1.5.0", createdAt: Date.now() - 8 * 24 * 3600 * 1000, data: "x" })
    );
    assert.equal((await t.call({ action: "carry-take" })).body.data, null);
    assert.equal(existsSync(path.join(t.deps.shareDir, "carry.json")), false);
  } finally {
    t.cleanup();
  }
});

test("unknown actions are refused", async () => {
  const t = setup();
  try {
    assert.equal((await t.call({ action: "rm -rf" })).status, 400);
  } finally {
    t.cleanup();
  }
});

test("every error code the job reports is listed for the app", () => {
  const source = readFileSync(appUpdatePath, "utf8");
  const reported = [
    ...source.matchAll(/(?:failJob\(current, |failInstall\(|errorCode: )"([A-Z_]+)"/g)
  ].map((match) => match[1]);
  assert.ok(reported.length > 5);
  for (const code of reported) assert.ok(ERROR_CODES.includes(code), code);
});

test("identity actions reach the Samsung sign-in", async () => {
  const t = setup();
  try {
    const begun = await t.call({ action: "identity-begin", strings: { title: "T" } });
    assert.equal(begun.body.state, "waiting");
    assert.deepEqual(begun.body.payload.strings, { title: "T" });
    assert.equal((await t.call({ action: "identity-status" })).body.state, "idle");
    assert.equal((await t.call({ action: "identity-cancel" })).body.state, "cancelled");
  } finally {
    t.cleanup();
  }
});
