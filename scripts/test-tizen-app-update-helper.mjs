import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = path.join(rootDir, "scripts", "fixtures", "tizen-app-update");
const appUpdateDir = path.join(rootDir, "services", "tizen", "app-update");
const { buildHelperWgt, HELPER_APP_ID } = require(path.join(appUpdateDir, "helper-build.cjs"));
const { createUpdater } = require(path.join(appUpdateDir, "helper", "service.cjs"));
const { readPkcs12 } = require(path.join(appUpdateDir, "pkcs12.cjs"));
const wgtZip = require(path.join(appUpdateDir, "wgt-zip.cjs"));
const { password } = JSON.parse(readFileSync(path.join(fixtureDir, "identities.json"), "utf8"));

const identity = {
  author: readPkcs12(readFileSync(path.join(fixtureDir, "author-forge.p12")), password),
  distributor: readPkcs12(readFileSync(path.join(fixtureDir, "distributor-forge.p12")), password)
};

test("helper wgt carries its config, page, service and signatures", () => {
  const entries = wgtZip.readZip(
    buildHelperWgt({ identity, version: "v1.6.0", packageDir: rootDir })
  );
  const names = entries.map((entry) => entry.name);
  for (const name of [
    "signature1.xml",
    "author-signature.xml",
    "config.xml",
    "index.html",
    "icon.png",
    "wordmark.png",
    "service/service.js",
    "service/sdb.cjs",
    "service/buffers.cjs"
  ]) {
    assert.ok(names.includes(name), `${name} is missing`);
  }
  const config = wgtZip
    .inflateEntry(entries.find((entry) => entry.name === "config.xml"))
    .toString("utf8");
  assert.match(config, /version="1\.6\.0"/);
  assert.match(config, new RegExp(`<tizen:application id="${HELPER_APP_ID}" package="NuvioUpdtr"`));
  assert.match(config, /<tizen:service id="NuvioUpdtr\.Service"/);
  assert.match(config, /<tizen:content src="service\/service\.js"\/>/);
});

test("the packaged helper service loads its own sdb client", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-helper-wgt-"));
  try {
    const entries = wgtZip.readZip(
      buildHelperWgt({ identity, version: "1.6.0", packageDir: rootDir })
    );
    for (const entry of entries.filter((item) => item.name.startsWith("service/"))) {
      mkdirSync(path.dirname(path.join(dir, entry.name)), { recursive: true });
      writeFileSync(path.join(dir, entry.name), wgtZip.inflateEntry(entry));
    }
    const packaged = require(path.join(dir, "service", "service.js"));
    assert.equal(typeof packaged.onStart, "function");
    const updater = packaged.createUpdater({
      paths: {
        plan: path.join(dir, "none.json"),
        dir: path.join(dir, "data"),
        result: path.join(dir, "data", "result.json")
      }
    });
    updater.run();
    assert.equal(updater.state().errorCode, "PLAN_MISSING");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fakeSdb(results = {}) {
  const commands = [];
  return {
    commands,
    packageCommand(command, options, callback) {
      commands.push(command);
      const verb = command.split(" ")[1];
      const result = results[verb] || { ok: true, code: null };
      setImmediate(() => callback(null, result));
    }
  };
}

// A stand-in for an HTTP request to the Updater's service.
function call(updater, { url, method = "GET", origin, remoteAddress = "127.0.0.1" }) {
  let status = 0;
  let body = "";
  updater.handle(
    { url, method, headers: origin ? { origin } : {}, socket: { remoteAddress } },
    {
      writeHead(code) {
        status = code;
      },
      end(chunk) {
        body = chunk;
      }
    }
  );
  return { status, body: JSON.parse(body) };
}

// Nuvio writes the plan in its folder; the Updater keeps its own in another.
function withPlan(plan, run) {
  const root = mkdtempSync(path.join(os.tmpdir(), "nuvio-updater-"));
  const paths = {
    plan: path.join(root, "update-plan.json"),
    dir: path.join(root, "updater"),
    result: path.join(root, "updater", "result.json")
  };
  if (plan) writeFileSync(paths.plan, JSON.stringify(plan));
  return Promise.resolve(run(paths)).finally(() => rmSync(root, { recursive: true, force: true }));
}

const basePlan = {
  mode: "update",
  tag: "1.6.0",
  packageId: "NuvioTV001",
  appId: "NuvioTV001.NuvioTV",
  stagedPath: "/home/owner/share/tmp/sdk_tools/nuvio-update.wgt"
};

function settle(updater, step) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    (function check() {
      if (updater.state().step === step) return resolve();
      if (Date.now() - started > 1000) return reject(new Error(`stuck at ${updater.state().step}`));
      setImmediate(check);
    })();
  });
}

test("update installs, records the result, opens Nuvio and removes itself", () =>
  withPlan(basePlan, async (paths) => {
    const sdb = fakeSdb();
    const later = [];
    const updater = createUpdater({ sdb, paths, setTimeout: (fn) => later.push(fn) });
    updater.run();
    await settle(updater, "opening");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(later.length, 1, "removal waits for the reopened Nuvio");
    later[0]();
    await settle(updater, "done");
    assert.deepEqual(sdb.commands, [
      "0 vd_appinstall NuvioTV001 /home/owner/share/tmp/sdk_tools/nuvio-update.wgt",
      "0 was_execute NuvioTV001.NuvioTV",
      "0 vd_appuninstall NuvioUpdtr"
    ]);
    const result = JSON.parse(readFileSync(paths.result, "utf8"));
    assert.equal(result.ok, true);
    assert.equal(result.tag, "1.6.0");
    assert.equal(result.packageId, "NuvioTV001");
  }));

test("replace uninstalls first", () =>
  withPlan({ ...basePlan, mode: "replace" }, async (paths) => {
    const sdb = fakeSdb();
    const updater = createUpdater({ sdb, paths, setTimeout: () => {} });
    updater.run();
    await settle(updater, "opening");
    assert.equal(sdb.commands[0], "0 vd_appuninstall NuvioTV001");
    assert.match(sdb.commands[1], /^0 vd_appinstall NuvioTV001 /);
  }));

test("an install failure keeps the Updater, and a retry does not uninstall again", () =>
  withPlan({ ...basePlan, mode: "replace" }, async (paths) => {
    const sdb = fakeSdb({ vd_appinstall: { ok: false, code: "INSTALL_REFUSED_AUTHOR" } });
    const updater = createUpdater({ sdb, paths, setTimeout: () => {} });
    updater.run();
    await settle(updater, "failed");
    assert.equal(updater.state().errorCode, "INSTALL_REFUSED_AUTHOR");
    assert.equal(JSON.parse(readFileSync(paths.result, "utf8")).ok, false);
    assert.ok(!sdb.commands.includes("0 vd_appuninstall NuvioUpdtr"));
    assert.equal(
      JSON.parse(readFileSync(path.join(paths.dir, "plan.json"), "utf8")).uninstalled,
      true
    );

    sdb.commands.length = 0;
    assert.equal(call(updater, { url: "/retry", method: "POST" }).status, 200);
    await settle(updater, "failed");
    assert.deepEqual(sdb.commands, [
      "0 vd_appinstall NuvioTV001 /home/owner/share/tmp/sdk_tools/nuvio-update.wgt"
    ]);
  }));

test("a missing or unexpected plan is refused before anything reaches sdbd", async () => {
  await withPlan(null, async (paths) => {
    const sdb = fakeSdb();
    const updater = createUpdater({ sdb, paths });
    updater.run();
    assert.equal(updater.state().errorCode, "PLAN_MISSING");
    assert.deepEqual(sdb.commands, []);
  });
  await withPlan({ ...basePlan, stagedPath: "/tmp/x.wgt; reboot" }, async (paths) => {
    const sdb = fakeSdb();
    const updater = createUpdater({ sdb, paths });
    updater.run();
    assert.equal(updater.state().errorCode, "PLAN_MISSING");
    assert.deepEqual(sdb.commands, []);
  });
});

test("the state endpoint answers loopback pages only", () =>
  withPlan(basePlan, async (paths) => {
    const updater = createUpdater({ sdb: fakeSdb(), paths });
    assert.equal(call(updater, { url: "/state" }).status, 200);
    assert.equal(call(updater, { url: "/state", origin: "file://" }).status, 200);
    assert.equal(call(updater, { url: "/state", origin: "https://evil.example" }).status, 403);
    assert.equal(call(updater, { url: "/state", remoteAddress: "192.0.2.5" }).status, 403);
  }));
