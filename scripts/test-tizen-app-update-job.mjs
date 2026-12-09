import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs";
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

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function setup(overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-job-"));
  const packageDir = path.join(dir, "package");
  mkdirSync(packageDir);
  writeFileSync(path.join(packageDir, "config.xml"), overrides.config || CONFIG);
  // Nuvio's private data folder, with the identity Nuvio made in it.
  const identityPath = path.join(dir, "data", "tizen-signing-identity.json");
  mkdirSync(path.dirname(identityPath));
  writeFileSync(identityPath, "NUVIO IDENTITY");
  const commands = [];
  const downloads = [];
  const helperBuilds = [];
  const readinessCalls = [];
  let finishDownload = null;
  const deps = {
    packageDir,
    stagingDir: path.join(dir, "staging"),
    shareDir: path.join(dir, "share"),
    checkReadiness: (options, callback) => {
      readinessCalls.push(options);
      const answer = () => callback(null, overrides.readiness || readyResult());
      if (overrides.holdReadiness) overrides.holdReadiness.push(answer);
      else answer();
    },
    resolveRelease: (options, callback) =>
      overrides.resolveError
        ? callback(overrides.resolveError)
        : callback(null, {
            tag: options.tag,
            version: overrides.version || "1.6.0",
            verifiedDigest: true,
            asset: { url: "https://github.com/x.wgt", size: 3, sha256: null }
          }),
    downloadAsset: (asset, dest, options, callback) => {
      const download = { asset, dest, options };
      downloads.push(download);
      download.finish = (error) => {
        if (!error && !overrides.downloadLosesFile) writeFileSync(dest, "WGT");
        callback(error || null);
      };
      finishDownload = download.finish;
      options.signal.onabort = () =>
        callback(Object.assign(new Error("cancelled"), { code: "CANCELLED" }));
      options.onProgress(1, 3);
      if (!overrides.holdDownload) download.finish();
    },
    checkArchive: (buffer, callback) => callback(overrides.archiveError || null),
    findIdentity: () => ({
      source: "nuvio",
      identity: { author: { chain: [Buffer.from("author")] }, distributor: {} }
    }),
    signWgt: (buffer) => Buffer.concat([buffer, Buffer.from("+SIGNED")]),
    verifyWgt: overrides.verify || (() => ({ ok: true, code: null })),
    buildHelperWgt: (options) => {
      helperBuilds.push(options);
      return Buffer.from("HELPER");
    },
    sdb: {
      packageCommand(command, options, callback) {
        commands.push(command);
        const verb = command.split(" ")[1];
        const result = (overrides.sdbResults || {})[verb] || { ok: true, code: null };
        setImmediate(() => callback(null, result));
      }
    },
    updaterResultPath: path.join(dir, "updater-result.json"),
    identityPath: () => identityPath,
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
    helperBuilds,
    readinessCalls,
    carryPath: path.join(dir, "share", "carry-NuvioTV001.json"),
    identityPath,
    staged: (jobId) => path.join(dir, "staging", `nuvio-update-${jobId}.wgt`),
    finishDownload: (error) => finishDownload(error),
    // The Updater's result for the job handed off last.
    writeResult(fields = {}) {
      const plan = helperBuilds.at(-1).plan;
      writeFileSync(
        deps.updaterResultPath,
        JSON.stringify({
          packageId: "NuvioTV001",
          planId: plan.planId,
          tag: plan.tag,
          mode: plan.mode,
          ok: true,
          code: null,
          at: Date.now() - 1000,
          ...fields
        })
      );
    },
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

// A staged replace job with its data carried, ready for install.
async function stagedReplace(t, data = '{"a":"1"}') {
  const started = await t.call({ action: "start", tag: "1.6.0", confirmReplace: true });
  await settled(t.call, started.body.jobId, ["staged"]);
  const put = await t.call({ action: "carry-put", jobId: started.body.jobId, data });
  assert.equal(put.status, 200);
  return started.body.jobId;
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
    assert.equal(readFileSync(t.staged(started.body.jobId), "utf8"), "WGT+SIGNED");
  } finally {
    t.cleanup();
  }
});

test("the app's own release listing reaches the release lookup", async () => {
  const t = setup();
  let seen = null;
  t.deps.resolveRelease = (options, callback) => {
    seen = options.known;
    callback(Object.assign(new Error("x"), { code: "RELEASE_UNVERIFIED" }));
  };
  try {
    const handle = createAppUpdate(t.deps);
    const started = await new Promise((resolve) =>
      handle(
        { action: "start", tag: "1.6.0", known: { size: 9000000, sha256: "ab", extra: 1 } },
        (status, body) => resolve(body)
      )
    );
    assert.deepEqual(seen, { size: 9000000, sha256: "ab" });
    const status = await new Promise((resolve) =>
      handle({ action: "status", jobId: started.jobId }, (code, body) => resolve(body))
    );
    assert.equal(status.errorCode, "RELEASE_UNVERIFIED");
  } finally {
    t.cleanup();
  }
});

test("start waits for a running install, and a new release replaces a staged one", async () => {
  const t = setup();
  try {
    const old = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, old.body.jobId, ["staged"]);
    const newer = await t.call({ action: "start", tag: "1.6.1" });
    assert.notEqual(newer.body.jobId, old.body.jobId);
    assert.equal((await t.call({ action: "status", jobId: old.body.jobId })).body.state, "lost");
    await settled(t.call, newer.body.jobId, ["staged"]);

    const installing = t.call({ action: "install", jobId: newer.body.jobId });
    const refused = await t.call({ action: "start", tag: "1.6.1" });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.errorCode, "INSTALL_BUSY");
    assert.equal((await installing).body.state, "handed-off");
    assert.equal((await t.call({ action: "start", tag: "1.6.1" })).body.errorCode, "INSTALL_BUSY");
  } finally {
    t.cleanup();
  }
});

test("a running job for an older release gives way to a newer one", async () => {
  const t = setup({ holdDownload: true });
  try {
    const old = await t.call({ action: "start", tag: "1.6.0" });
    const newer = await t.call({ action: "start", tag: "1.6.1" });
    assert.notEqual(newer.body.jobId, old.body.jobId);
    assert.equal(t.downloads[0].options.signal.aborted, true);
  } finally {
    t.cleanup();
  }
});

test("a staged file that cannot be read fails the job instead of the service", async () => {
  const t = setup({ downloadLosesFile: true });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    const done = await settled(t.call, started.body.jobId, ["failed"]);
    assert.equal(done.errorCode, "DAMAGED_PACKAGE");
  } finally {
    t.cleanup();
  }
});

test("a package that does not unpack as it declares is damaged", async () => {
  const t = setup({ archiveError: new Error("A ZIP entry unpacks to more than it declares") });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    const done = await settled(t.call, started.body.jobId, ["failed"]);
    assert.equal(done.errorCode, "DAMAGED_PACKAGE");
    assert.equal(existsSync(t.staged(started.body.jobId)), false);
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

test("starts that overlap while readiness is checked make one job", async () => {
  const held = [];
  const t = setup({ holdReadiness: held, holdDownload: true });
  try {
    const first = t.call({ action: "start", tag: "1.6.0" });
    const second = t.call({ action: "start", tag: "1.6.0" });
    assert.equal(held.length, 1, "the second start waits for the first");
    held[0]();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.body.jobId, b.body.jobId);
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

test("a cancelled job's download never lands in the next job's package", async () => {
  const t = setup({ holdDownload: true });
  try {
    const first = await t.call({ action: "start", tag: "1.6.0" });
    await t.call({ action: "cancel", jobId: first.body.jobId });
    const second = await t.call({ action: "start", tag: "1.6.0" });
    assert.notEqual(t.downloads[1].dest, t.downloads[0].dest);
    t.downloads[1].finish();
    const done = await settled(t.call, second.body.jobId, ["staged", "failed"]);
    assert.equal(done.state, "staged");
    assert.equal(readFileSync(t.staged(second.body.jobId), "utf8"), "WGT+SIGNED");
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
    assert.equal(existsSync(t.staged(started.body.jobId)), false);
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

test("replace requires confirmReplace, also for a job that is already staged", async () => {
  const readiness = { ...readyResult("replace") };
  const t = setup({ readiness });
  try {
    const refused = await t.call({ action: "start", tag: "1.6.0" });
    assert.equal(refused.body.errorCode, "REPLACE_NOT_CONFIRMED");
    const started = await t.call({ action: "start", tag: "1.6.0", confirmReplace: true });
    const done = await settled(t.call, started.body.jobId, ["staged"]);
    assert.equal(done.mode, "replace");
    // Readiness now says update (an identity that matches appeared), but the
    // staged job still replaces the install.
    Object.assign(readiness, readyResult("update"));
    const reused = await t.call({ action: "start", tag: "1.6.0" });
    assert.equal(reused.status, 409);
    assert.equal(reused.body.errorCode, "REPLACE_NOT_CONFIRMED");
    assert.equal(reused.body.mode, "replace");
    const confirmed = await t.call({ action: "start", tag: "1.6.0", confirmReplace: true });
    assert.equal(confirmed.body.jobId, started.body.jobId);
    assert.equal(confirmed.body.mode, "replace");
  } finally {
    t.cleanup();
  }
});

test("install builds the Nuvio Updater with its plan inside and hands off", async () => {
  const t = setup({ readiness: readyResult("replace") });
  try {
    const jobId = await stagedReplace(t);
    const { body } = await t.call({
      action: "install",
      jobId,
      strings: { title: "Nuvio wird aktualisiert" }
    });
    assert.equal(body.state, "handed-off");
    assert.deepEqual(t.commands, [
      "0 vd_appuninstall NuvioUpdtr",
      `0 vd_appinstall NuvioUpdtr ${t.deps.stagingDir}/nuvio-updater.wgt`,
      "0 was_execute NuvioUpdtr.Updater"
    ]);
    const { plan } = t.helperBuilds[0];
    assert.match(plan.planId, new RegExp(`^${jobId}-[0-9a-f]{8}$`));
    // A new secret for the Updater's page with every plan.
    assert.match(plan.token, /^[0-9a-f]{32}$/);
    assert.deepEqual(
      { ...plan, planId: null, token: null },
      {
        planId: null,
        token: null,
        jobId,
        mode: "replace",
        tag: "1.6.0",
        packageId: "NuvioTV001",
        appId: "NuvioTV001.NuvioTV",
        stagedPath: t.staged(jobId),
        stagedSha256: sha256("WGT+SIGNED"),
        strings: { title: "Nuvio wird aktualisiert" }
      }
    );
    assert.equal(existsSync(path.join(t.deps.shareDir, "update-plan.json")), false);
  } finally {
    t.cleanup();
  }
});

test("a replace is not handed off without the data carried for that job", async () => {
  const t = setup({ readiness: readyResult("replace") });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0", confirmReplace: true });
    await settled(t.call, started.body.jobId, ["staged"]);
    const refused = await t.call({ action: "install", jobId: started.body.jobId });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.errorCode, "CARRY_MISSING");
    assert.deepEqual(t.commands, []);
    // Still staged: the app can put the carry and try again.
    assert.equal(
      (await t.call({ action: "status", jobId: started.body.jobId })).body.state,
      "staged"
    );
  } finally {
    t.cleanup();
  }
});

test("a staged package changed before install is not handed off", async () => {
  const t = setup();
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, started.body.jobId, ["staged"]);
    writeFileSync(t.staged(started.body.jobId), "SWAPPED");
    const { status, body } = await t.call({ action: "install", jobId: started.body.jobId });
    assert.equal(status, 500);
    assert.equal(body.errorCode, "DAMAGED_PACKAGE");
    assert.deepEqual(t.commands, []);
  } finally {
    t.cleanup();
  }
});

test("an Updater that does not start fails the job and removes the package", async () => {
  const t = setup({ sdbResults: { was_execute: { ok: false, code: "INSTALL_FAILED" } } });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, started.body.jobId, ["staged"]);
    const { status, body } = await t.call({ action: "install", jobId: started.body.jobId });
    assert.equal(status, 500);
    assert.equal(body.errorCode, "INSTALL_FAILED");
    assert.equal(existsSync(t.staged(started.body.jobId)), false);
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
    assert.ok(existsSync(t.staged(started.body.jobId)));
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

test("after the Updater failed, the job ends with its reason and a retry can start", async () => {
  const t = setup();
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, started.body.jobId, ["staged"]);
    await t.call({ action: "install", jobId: started.body.jobId });
    // Nuvio was paused, not closed: the same service sees the result.
    t.writeResult({ ok: false, code: "INSTALL_REFUSED_PLATFORM" });
    const status = await t.call({ action: "status", jobId: started.body.jobId });
    assert.equal(status.body.state, "failed");
    assert.equal(status.body.errorCode, "INSTALL_REFUSED_PLATFORM");
    const retry = await t.call({ action: "start", tag: "1.6.0" });
    assert.equal(retry.status, 200);
    assert.notEqual(retry.body.jobId, started.body.jobId);
  } finally {
    t.cleanup();
  }
});

test("result-take ends a handed-off job, and a handoff without a result stops blocking", async () => {
  let clock = Date.now();
  const t = setup({ clock: () => clock });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, started.body.jobId, ["staged"]);
    await t.call({ action: "install", jobId: started.body.jobId });
    assert.equal((await t.call({ action: "result-take" })).body.result, null);
    assert.equal((await t.call({ action: "start", tag: "1.6.0" })).status, 200);

    const second = setup({ clock: () => clock });
    try {
      const job = await second.call({ action: "start", tag: "1.6.0" });
      await settled(second.call, job.body.jobId, ["staged"]);
      await second.call({ action: "install", jobId: job.body.jobId });
      assert.equal(
        (await second.call({ action: "start", tag: "1.6.0" })).body.errorCode,
        "INSTALL_BUSY"
      );
      clock += 11 * 60 * 1000;
      assert.equal((await second.call({ action: "start", tag: "1.6.0" })).status, 200);
    } finally {
      second.cleanup();
    }
  } finally {
    t.cleanup();
  }
});

test("an author refusal turns the next readiness into a replace with that identity", async () => {
  const t = setup();
  try {
    const started = await t.call({ action: "start", tag: "1.6.0" });
    await settled(t.call, started.body.jobId, ["staged"]);
    await t.call({ action: "install", jobId: started.body.jobId });
    t.writeResult({ ok: false, code: "INSTALL_REFUSED_AUTHOR" });
    const { body } = await t.call({ action: "result-take" });
    assert.equal(body.result.code, "INSTALL_REFUSED_AUTHOR");
    await t.call({ action: "readiness" });
    assert.deepEqual(t.readinessCalls.at(-1).refusedAuthorCert, Buffer.from("author"));
  } finally {
    t.cleanup();
  }
});

test("result-take reads the Updater's result and removes a leftover Updater", async () => {
  const t = setup();
  try {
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
    assert.deepEqual(t.commands, ["0 vd_appuninstall NuvioUpdtr"]);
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

test("carry-put is only taken for the staged replace job it names", async () => {
  const update = setup();
  try {
    assert.equal((await update.call({ action: "carry-put", jobId: "x", data: "{}" })).status, 409);
    const started = await update.call({ action: "start", tag: "1.6.0" });
    await settled(update.call, started.body.jobId, ["staged"]);
    const put = await update.call({ action: "carry-put", jobId: started.body.jobId, data: "{}" });
    assert.equal(put.status, 409, "an update keeps the data in place");
    assert.equal(existsSync(update.carryPath), false);
  } finally {
    update.cleanup();
  }
  const t = setup({ readiness: readyResult("replace") });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0", confirmReplace: true });
    await settled(t.call, started.body.jobId, ["staged"]);
    assert.equal((await t.call({ action: "carry-put", jobId: "other", data: "{}" })).status, 409);
    assert.equal(
      (await t.call({ action: "carry-put", jobId: started.body.jobId, data: "{}" })).status,
      200
    );
    const carry = JSON.parse(readFileSync(t.carryPath, "utf8"));
    assert.equal(carry.packageId, "NuvioTV001");
    assert.equal(carry.jobId, started.body.jobId);
    assert.equal(carry.version, "1.6.0");
    assert.equal(carry.identity, "NUVIO IDENTITY", "the replace wipes the private copy");
  } finally {
    t.cleanup();
  }
});

// The reinstalled Nuvio: same package at the new version, where the
// Updater reported the replace done.
function reinstalled(t, version = "1.6.0") {
  writeFileSync(
    path.join(t.deps.packageDir, "config.xml"),
    CONFIG.replace('version="1.5.0"', `version="${version}"`)
  );
}

test("carried data goes out once, to the version the Updater installed", async () => {
  const t = setup({ readiness: readyResult("replace") });
  try {
    const jobId = await stagedReplace(t);
    await t.call({ action: "install", jobId });
    t.writeResult();
    reinstalled(t);
    // The uninstall wiped Nuvio's private folder.
    rmSync(t.identityPath);
    const fresh = createAppUpdate(t.deps);
    const take = () =>
      new Promise((resolve) =>
        fresh({ action: "carry-take" }, (status, body) => resolve(body.data))
      );
    assert.equal(await take(), '{"a":"1"}');
    assert.equal(readFileSync(t.identityPath, "utf8"), "NUVIO IDENTITY");
    assert.equal(statSync(t.identityPath).mode & 0o777, 0o600);
    assert.equal(await take(), null, "read once: a second start restores nothing");
    assert.equal(existsSync(t.carryPath), false);
  } finally {
    t.cleanup();
  }
});

test("a carry without a matching, successful replace is dropped unread", async () => {
  for (const [label, prepare] of [
    ["no result", (t) => rmSync(t.deps.updaterResultPath, { force: true })],
    ["failed install", (t) => t.writeResult({ ok: false, code: "INSTALL_FAILED" })],
    ["an update, not a replace", (t) => t.writeResult({ mode: "update" })],
    ["another job's plan", (t) => t.writeResult({ planId: "0-0-ffffffff" })],
    ["an old result", (t) => t.writeResult({ at: Date.now() - 2 * 3600 * 1000 })],
    ["another version", (t) => reinstalled(t, "1.6.1")],
    ["still the old version", (t) => reinstalled(t, "1.5.0")]
  ]) {
    const t = setup({ readiness: readyResult("replace") });
    try {
      const jobId = await stagedReplace(t);
      await t.call({ action: "install", jobId });
      t.writeResult();
      reinstalled(t);
      rmSync(t.identityPath);
      prepare(t);
      const fresh = createAppUpdate(t.deps);
      const data = await new Promise((resolve) =>
        fresh({ action: "carry-take" }, (status, body) => resolve(body.data))
      );
      assert.equal(data, null, label);
      assert.equal(existsSync(t.identityPath), false, label);
      assert.equal(existsSync(t.carryPath), false, label);
    } finally {
      t.cleanup();
    }
  }
});

test("another package's carry is neither given nor deleted", async () => {
  const t = setup();
  const otherPath = path.join(t.deps.shareDir, "carry-NuvioTst01.json");
  try {
    mkdirSync(t.deps.shareDir, { recursive: true });
    writeFileSync(
      otherPath,
      JSON.stringify({
        packageId: "NuvioTst01",
        version: "1.5.0",
        createdAt: Date.now(),
        data: "x"
      })
    );
    assert.equal((await t.call({ action: "carry-take" })).body.data, null);
    await t.call({ action: "result-take" });
    assert.ok(existsSync(otherPath));
  } finally {
    t.cleanup();
  }
});

test("a failed or cancelled update leaves no carry", async () => {
  const t = setup({
    readiness: readyResult("replace"),
    sdbResults: { vd_appinstall: { ok: false, code: "INSTALL_REFUSED_CERT" } }
  });
  try {
    const first = await stagedReplace(t);
    assert.equal((await t.call({ action: "install", jobId: first })).status, 500);
    assert.equal(existsSync(t.carryPath), false, "failed install");

    const second = await stagedReplace(t);
    await t.call({ action: "cancel", jobId: second });
    assert.equal(existsSync(t.carryPath), false, "cancelled job");
  } finally {
    t.cleanup();
  }
});

test("carried data older than a day is deleted unread by any call", async () => {
  let clock = Date.now();
  const t = setup({ readiness: readyResult("replace"), clock: () => clock });
  try {
    await stagedReplace(t);
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    utimesSync(t.carryPath, old, old);
    await t.call({ action: "status", jobId: "x" });
    assert.equal(existsSync(t.carryPath), false);
  } finally {
    t.cleanup();
  }
});

test("carried data is not written through a link left in the share folder", async () => {
  const t = setup({ readiness: readyResult("replace") });
  try {
    const started = await t.call({ action: "start", tag: "1.6.0", confirmReplace: true });
    await settled(t.call, started.body.jobId, ["staged"]);
    mkdirSync(t.deps.shareDir, { recursive: true });
    const victim = path.join(t.dir, "victim");
    writeFileSync(victim, "keep");
    symlinkSync(victim, t.carryPath);
    const put = await t.call({ action: "carry-put", jobId: started.body.jobId, data: "{}" });
    assert.equal(put.status, 200);
    assert.equal(readFileSync(victim, "utf8"), "keep");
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
