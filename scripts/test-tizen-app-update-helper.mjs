import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = path.join(rootDir, "scripts", "fixtures", "tizen-app-update");
const appUpdateDir = path.join(rootDir, "services", "tizen", "app-update");
const { buildHelperWgt, HELPER_APP_ID } = require(path.join(appUpdateDir, "helper-build.cjs"));
const { createUpdater } = require(path.join(appUpdateDir, "helper", "service.cjs"));
// In the Updater package share-file.cjs sits next to the service.
const shareFile = require(path.join(appUpdateDir, "share-file.cjs"));
const makeUpdater = (options) => createUpdater({ shareFile, ...options });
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
    "service/buffers.cjs",
    "service/share-file.cjs"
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

test("the helper page is built in the app's language", () => {
  const pageOf = (strings) =>
    wgtZip
      .inflateEntry(
        wgtZip
          .readZip(buildHelperWgt({ identity, version: "1.6.0", packageDir: rootDir, strings }))
          .find((entry) => entry.name === "index.html")
      )
      .toString("utf8");
  const englishPage = pageOf(null);
  assert.match(englishPage, /var builtStrings = null; \/\/ @@STRINGS@@/);
  const withToken = wgtZip
    .inflateEntry(
      wgtZip
        .readZip(
          buildHelperWgt({
            identity,
            version: "1.6.0",
            packageDir: rootDir,
            plan: { ...basePlan, stagedPath: "/x" }
          })
        )
        .find((entry) => entry.name === "index.html")
    )
    .toString("utf8");
  assert.match(withToken, new RegExp(`var TOKEN = "${basePlan.token}";`));
  assert.match(englishPage, /var TOKEN = ""; \/\/ @@TOKEN@@/);
  const page = pageOf({
    title: "Nuvio wird aktualisiert",
    errors: { SERVICE_UNAVAILABLE: "</script>\u2028" }
  });
  assert.match(page, /var builtStrings = \{"title":"Nuvio wird aktualisiert",/);
  assert.match(page, /"SERVICE_UNAVAILABLE":"\\u003c\/script>\\u2028"/);
  assert.equal(
    page.split("</script>").length,
    englishPage.split("</script>").length,
    "no script closed early"
  );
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
        plan: path.join(dir, "service", "plan.json"),
        dir: path.join(dir, "data"),
        result: path.join(dir, "data", "result.json"),
        share: path.join(dir, "share"),
        staging: path.join(dir, "staging")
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
function call(updater, { url, method = "GET", origin, remoteAddress = "127.0.0.1", headers = {} }) {
  let status = 0;
  let body = "";
  updater.handle(
    { url, method, headers: origin ? { ...headers, origin } : headers, socket: { remoteAddress } },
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

const STAGED = Buffer.from("SIGNED NUVIO 1.6.0");

// The plan is built into the Updater package (paths.plan); the staged file
// and Nuvio's carried data sit in the share folder.
function withPlan(plan, run, { carry = plan && plan.mode === "replace" } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "nuvio-updater-"));
  const paths = {
    plan: path.join(root, "package", "plan.json"),
    dir: path.join(root, "updater"),
    result: path.join(root, "updater", "result.json"),
    share: path.join(root, "nuvio"),
    staging: path.join(root, "sdk_tools")
  };
  mkdirSync(path.dirname(paths.plan));
  mkdirSync(paths.share);
  mkdirSync(paths.staging);
  const resolved = plan && {
    ...plan,
    stagedPath: plan.stagedPath || path.join(paths.staging, "nuvio-update-1-1.wgt")
  };
  if (resolved) {
    writeFileSync(paths.plan, JSON.stringify(resolved));
    if (resolved.stagedPath.startsWith(root)) writeFileSync(resolved.stagedPath, STAGED);
  }
  paths.carry = path.join(paths.share, "carry-NuvioTV001.json");
  if (carry) {
    writeFileSync(
      paths.carry,
      JSON.stringify({ packageId: "NuvioTV001", jobId: "1-1", createdAt: Date.now(), data: "{}" })
    );
  }
  return Promise.resolve(run(paths, resolved)).finally(() =>
    rmSync(root, { recursive: true, force: true })
  );
}

const basePlan = {
  planId: "1-1-ab12",
  jobId: "1-1",
  mode: "update",
  tag: "1.6.0",
  packageId: "NuvioTV001",
  appId: "NuvioTV001.NuvioTV",
  stagedSha256: crypto.createHash("sha256").update(STAGED).digest("hex"),
  token: "0123456789abcdef0123456789abcdef"
};
const retryUrl = `/retry?token=${basePlan.token}`;
const closeUrl = `/close?token=${basePlan.token}`;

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
  withPlan(basePlan, async (paths, plan) => {
    const sdb = fakeSdb();
    const later = [];
    const updater = makeUpdater({ sdb, paths, setTimeout: (fn) => later.push(fn) });
    updater.run();
    await settle(updater, "opening");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(later.length, 1, "removal waits for the reopened Nuvio");
    later[0]();
    await settle(updater, "done");
    assert.deepEqual(sdb.commands, [
      `0 vd_appinstall NuvioTV001 ${plan.stagedPath}`,
      "0 was_execute NuvioTV001.NuvioTV",
      "0 vd_appuninstall NuvioUpdtr"
    ]);
    const result = JSON.parse(readFileSync(paths.result, "utf8"));
    assert.equal(result.ok, true);
    assert.equal(result.tag, "1.6.0");
    assert.equal(result.mode, "update");
    assert.equal(result.packageId, "NuvioTV001");
    assert.equal(result.planId, "1-1-ab12");
  }));

test("replace uninstalls first", () =>
  withPlan({ ...basePlan, mode: "replace" }, async (paths) => {
    const sdb = fakeSdb();
    const updater = makeUpdater({ sdb, paths, setTimeout: () => {} });
    updater.run();
    await settle(updater, "opening");
    assert.equal(sdb.commands[0], "0 vd_appuninstall NuvioTV001");
    assert.match(sdb.commands[1], /^0 vd_appinstall NuvioTV001 /);
  }));

test("an install failure keeps the Updater, and a retry does not uninstall again", () =>
  withPlan({ ...basePlan, mode: "replace" }, async (paths, plan) => {
    const sdb = fakeSdb({ vd_appinstall: { ok: false, code: "INSTALL_REFUSED_AUTHOR" } });
    const updater = makeUpdater({ sdb, paths, setTimeout: () => {} });
    updater.run();
    await settle(updater, "failed");
    assert.equal(updater.state().errorCode, "INSTALL_REFUSED_AUTHOR");
    assert.equal(JSON.parse(readFileSync(paths.result, "utf8")).ok, false);
    assert.ok(!sdb.commands.includes("0 vd_appuninstall NuvioUpdtr"));
    assert.deepEqual(JSON.parse(readFileSync(path.join(paths.dir, "progress.json"), "utf8")), {
      planId: "1-1-ab12",
      uninstalled: true
    });
    // Nuvio is gone: its data stays for a retry.
    assert.ok(existsSync(paths.carry));

    sdb.commands.length = 0;
    assert.equal(call(updater, { url: retryUrl, method: "POST" }).status, 200);
    await settle(updater, "failed");
    assert.deepEqual(sdb.commands, [`0 vd_appinstall NuvioTV001 ${plan.stagedPath}`]);

    // Closing after the failure gives the update up, and the data with it.
    assert.equal(call(updater, { url: closeUrl, method: "POST" }).status, 200);
    assert.equal(existsSync(paths.carry), false);
  }));

test("progress of an earlier plan for the same release is ignored", () =>
  withPlan({ ...basePlan, mode: "replace" }, async (paths) => {
    // An earlier replace to 1.6.0 uninstalled Nuvio and failed; Nuvio was
    // then reinstalled from a PC, and this is a new plan for the same tag.
    mkdirSync(paths.dir);
    writeFileSync(
      path.join(paths.dir, "progress.json"),
      JSON.stringify({ planId: "0-1-old", uninstalled: true })
    );
    const sdb = fakeSdb();
    makeUpdater({ sdb, paths, setTimeout: () => {} }).run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(sdb.commands[0], "0 vd_appuninstall NuvioTV001");
  }));

test("a replace without the data Nuvio saved for it never uninstalls Nuvio", async () => {
  await withPlan(
    { ...basePlan, mode: "replace" },
    async (paths) => {
      const sdb = fakeSdb();
      const updater = makeUpdater({ sdb, paths, setTimeout: () => {} });
      updater.run();
      assert.equal(updater.state().errorCode, "CARRY_MISSING");
      assert.deepEqual(sdb.commands, []);
    },
    { carry: false }
  );
  await withPlan({ ...basePlan, mode: "replace" }, async (paths) => {
    // Saved for another job, or more than a day ago: not this update's data.
    for (const carry of [
      { packageId: "NuvioTV001", jobId: "9-9", createdAt: Date.now(), data: "{}" },
      { packageId: "NuvioTV001", jobId: "1-1", createdAt: Date.now() - 25 * 3600e3, data: "{}" }
    ]) {
      writeFileSync(paths.carry, JSON.stringify(carry));
      const sdb = fakeSdb();
      const updater = makeUpdater({ sdb, paths, setTimeout: () => {} });
      updater.run();
      assert.equal(updater.state().errorCode, "CARRY_MISSING");
      assert.deepEqual(sdb.commands, []);
    }
    assert.equal(existsSync(paths.carry), false, "the expired data was deleted");
  });
});

test("a staged package changed after Nuvio signed it is not installed", () =>
  withPlan({ ...basePlan, mode: "replace" }, async (paths, plan) => {
    writeFileSync(plan.stagedPath, "SOMETHING ELSE");
    const sdb = fakeSdb();
    const updater = makeUpdater({ sdb, paths, setTimeout: () => {} });
    updater.run();
    assert.equal(updater.state().errorCode, "DAMAGED_PACKAGE");
    assert.deepEqual(sdb.commands, []);
    // Nuvio was not touched, so its saved data is no longer needed.
    assert.equal(existsSync(paths.carry), false);
  }));

test("the Updater's files in the share folder are not written through links", () =>
  withPlan(basePlan, async (paths) => {
    mkdirSync(paths.dir);
    const victim = path.join(paths.share, "victim");
    writeFileSync(victim, "keep");
    symlinkSync(victim, paths.result);
    const updater = makeUpdater({ sdb: fakeSdb(), paths, setTimeout: () => {} });
    updater.run();
    await settle(updater, "opening");
    assert.equal(readFileSync(victim, "utf8"), "keep");
    assert.equal(JSON.parse(readFileSync(paths.result, "utf8")).ok, true);
  }));

test("a missing or unexpected plan is refused before anything reaches sdbd", async () => {
  await withPlan(null, async (paths) => {
    const sdb = fakeSdb();
    const updater = makeUpdater({ sdb, paths });
    updater.run();
    assert.equal(updater.state().errorCode, "PLAN_MISSING");
    assert.deepEqual(sdb.commands, []);
  });
  for (const bad of [
    { stagedPath: "/tmp/x.wgt; reboot" },
    { packageId: "NuvioTV001; reboot" },
    { appId: "OtherApp01.Other" },
    { stagedSha256: "" },
    { planId: undefined },
    { token: undefined },
    { token: "short" }
  ]) {
    await withPlan({ ...basePlan, ...bad }, async (paths) => {
      const sdb = fakeSdb();
      const updater = makeUpdater({ sdb, paths });
      updater.run();
      assert.equal(updater.state().errorCode, "PLAN_MISSING", JSON.stringify(bad));
      assert.deepEqual(sdb.commands, []);
    });
  }
});

test("the state endpoint answers loopback pages only", () =>
  withPlan(basePlan, async (paths) => {
    const updater = makeUpdater({ sdb: fakeSdb(), paths });
    assert.equal(call(updater, { url: "/state" }).status, 200);
    assert.equal(call(updater, { url: "/state", origin: "file://" }).status, 200);
    assert.equal(call(updater, { url: "/state", origin: "https://evil.example" }).status, 403);
    assert.equal(call(updater, { url: "/state", remoteAddress: "192.0.2.5" }).status, 403);
    // A plugin's fetch through Nuvio's proxy carries this header.
    const marked = { "x-nuvio-plugin-fetch": "1" };
    assert.equal(call(updater, { url: "/state", headers: marked }).status, 403);
    assert.equal(call(updater, { url: retryUrl, method: "POST", headers: marked }).status, 403);
  }));

test("Retry and Close need the token built into the Updater's page", () =>
  withPlan({ ...basePlan, mode: "replace" }, async (paths) => {
    const sdb = fakeSdb({ vd_appinstall: { ok: false, code: "INSTALL_FAILED" } });
    const updater = makeUpdater({ sdb, paths, setTimeout: () => {} });
    updater.run();
    await settle(updater, "failed");
    sdb.commands.length = 0;
    for (const route of ["/retry", "/close"]) {
      for (const url of [
        route,
        `${route}?token=`,
        `${route}?token=${basePlan.token.slice(1)}`,
        `${route}?token=${"f".repeat(32)}`
      ]) {
        assert.equal(call(updater, { url, method: "POST" }).status, 403, url);
        assert.equal(call(updater, { url, method: "POST", origin: "file://" }).status, 403, url);
      }
    }
    // Neither a retry nor the carried data given up.
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sdb.commands, []);
    assert.ok(existsSync(paths.carry));
    assert.equal(call(updater, { url: "/state?token=x" }).status, 200);
  }));

// Runs the Updater page's script with a fake TV: `version` is what
// tizen.systeminfo reports, the service never answers unless `answer` is set.
function runUpdaterPage({ version, bridge = {}, webService = false }) {
  const html = readFileSync(path.join(appUpdateDir, "helper", "index.html"), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  let clock = 1000;
  let timers = [];
  const starts = [];
  const requests = [];
  const keyHandlers = [];
  const element = () => ({ textContent: "", className: "", addEventListener() {} });
  const elements = {};
  const page = {
    answer: null,
    starts,
    requests,
    subtitle: () => elements.subtitle.textContent,
    advance(ms) {
      const until = clock + ms;
      while (clock < until) {
        clock += 100;
        const due = timers.filter((timer) => timer.at <= clock);
        timers = timers.filter((timer) => timer.at > clock);
        due.forEach((timer) => timer.fn());
      }
    },
    press(keyCode) {
      keyHandlers.forEach((handler) => handler({ keyCode, preventDefault() {} }));
    }
  };
  class FakeXhr {
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    send() {
      requests.push(`${this.method} ${this.url}`);
      const answer = page.answer;
      timers.push({
        at: clock,
        fn: () => {
          if (!answer) return this.onerror();
          this.status = 200;
          this.responseText = JSON.stringify(answer);
          this.onload();
        }
      });
    }
  }
  const window = {
    __NUVIO_UPDATER_WRT_SERVICE__: {
      ...bridge,
      startService: bridge.startService && ((id) => starts.push(`wrt:${id}`))
    },
    tizen: {
      systeminfo: {
        getCapability: (name) => (/platform\.version/.test(name) ? version : webService)
      },
      application: {
        launch: (id) => starts.push(`launch:${id}`),
        launchAppControl: (control, id) => starts.push(`app-control:${id}`),
        getCurrentApplication: () => ({ exit: () => starts.push("exit") })
      },
      ApplicationControl: function () {},
      tvinputdevice: { registerKey() {} }
    }
  };
  if (bridge.Service) {
    window.__NUVIO_UPDATER_WRT_SERVICE__.Service = function (id) {
      this.start = () => starts.push(`class:${id}`);
    };
  }
  vm.runInNewContext(script, {
    window,
    navigator: { userAgent: "" },
    document: {
      getElementById: (id) => (elements[id] = elements[id] || element()),
      addEventListener: (type, handler) => keyHandlers.push(handler)
    },
    XMLHttpRequest: FakeXhr,
    setTimeout: (fn, ms) => timers.push({ at: clock + ms, fn }),
    Date: { now: () => clock },
    Object
  });
  page.advance(100);
  return page;
}

test("the Updater page starts its service in Nuvio's order for each firmware and keeps trying", () => {
  const id = "NuvioUpdtr.Service";
  // Tizen 5.5 acknowledges wrt:service without starting anything.
  const legacy = runUpdaterPage({ version: "5.5", bridge: { startService: true } });
  legacy.advance(9000);
  assert.deepEqual(legacy.starts.slice(0, 3), [`launch:${id}`, `wrt:${id}`, `launch:${id}`]);

  const tizen6 = runUpdaterPage({ version: "6.0", bridge: { Service: true }, webService: true });
  tizen6.advance(9000);
  // Before Tizen 9 the Service class is not used; app control comes second.
  assert.deepEqual(tizen6.starts.slice(0, 2), [`app-control:${id}`, `launch:${id}`]);

  const tizen9 = runUpdaterPage({ version: "9.0", bridge: { Service: true } });
  tizen9.advance(5000);
  assert.deepEqual(tizen9.starts.slice(0, 2), [`class:${id}`, `launch:${id}`]);
});

test("Try again starts a service that never answered again, Close tells a running one", () => {
  const page = runUpdaterPage({ version: "5.5", bridge: { startService: true } });
  page.advance(31000);
  assert.match(page.subtitle(), /refused/);
  const before = page.starts.length;
  page.advance(10000);
  assert.equal(page.starts.length, before, "it stops trying after giving up");
  page.press(13); // Try again, focused first
  page.advance(1000);
  assert.equal(page.starts.length, before + 1);
  assert.equal(page.starts.at(-1), "launch:NuvioUpdtr.Service");

  page.answer = { returnValue: true, step: "failed", errorCode: "INSTALL_FAILED" };
  page.advance(1000);
  page.press(39); // Close
  page.press(13);
  page.advance(100);
  assert.ok(page.requests.includes("POST http://127.0.0.1:2713/close?token="));
  assert.equal(page.starts.at(-1), "exit");
});

test("a plan that already succeeded is not run again", () =>
  withPlan(basePlan, async (paths, plan) => {
    mkdirSync(path.dirname(paths.result), { recursive: true });
    writeFileSync(
      paths.result,
      JSON.stringify({ packageId: "NuvioTV001", planId: plan.planId, ok: true, at: Date.now() })
    );
    // The staged package is gone after a successful install.
    rmSync(plan.stagedPath, { force: true });
    const sdb = fakeSdb();
    const updater = makeUpdater({ sdb, paths, setTimeout: () => {} });
    updater.run();
    await settle(updater, "done");
    assert.deepEqual(sdb.commands, []);
    assert.equal(JSON.parse(readFileSync(paths.result, "utf8")).ok, true, "the result is kept");
  }));

test("a second instance of the Updater service, without the port, runs nothing", async () => {
  const http = await import("node:http");
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const holder = http.createServer(() => {});
  await new Promise((resolve) => holder.listen(0, resolve));
  const port = holder.address().port;
  const service = require("../services/tizen/app-update/helper/service.cjs");
  let runs = 0;
  try {
    service.start({ updater: { run: () => (runs += 1), handle: () => {} }, port });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(runs, 0, "the port belongs to the instance that runs the plan");
  } finally {
    service.onStop?.();
    holder.close();
  }
});
