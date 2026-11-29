/* global module, require, __dirname */
"use strict";

// Nuvio Updater service. Nuvio cannot outlive the install of its own
// package, so it hands the install to this small package: uninstall Nuvio
// first when the signing certificate changes, install the staged update,
// record the result, open Nuvio again, then remove this package. On failure
// the package stays so the user can try again.
//
// Starting the Updater puts Nuvio in the background, where the TV freezes
// its page and its services. Nuvio therefore builds this package with the
// plan inside it (service/plan.json): which package and version to install,
// from which staged file and with which SHA-256, and the token the page
// built with it sends on /retry and /close. Nothing outside the package can
// change the plan, and a plan from an earlier run cannot be picked up. The Updater's own progress and the result are files under
// /home/owner/share, which every app of this user can read.

var crypto = require("crypto");
var fs = require("fs");
var http = require("http");
var path = require("path");

var PORT = 2713;
var DEFAULT_PATHS = {
  plan: path.join(__dirname, "plan.json"),
  dir: "/home/owner/share/nuvio-updater",
  result: "/home/owner/share/nuvio-updater/result.json",
  share: "/home/owner/share/nuvio",
  staging: "/home/owner/share/tmp/sdk_tools"
};
var OWN_PACKAGE_ID = "NuvioUpdtr";
var PACKAGE_TIMEOUT_MS = 180000;
var LAUNCH_TIMEOUT_MS = 30000;
// Time for the reopened Nuvio to start before this package removes itself.
var SELF_REMOVE_DELAY_MS = 15000;
// The carried data holds account tokens: older than this, it is deleted.
var CARRY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
var PRIVATE_FILE_MODE = 384; // 0600
// Set by Nuvio's plugin fetch proxy (plugin-http.cjs) on every plugin
// request: a plugin must not drive the Updater.
var PLUGIN_FETCH_HEADER = "x-nuvio-plugin-fetch";

function isLoopback(request) {
  var address = String((request.socket && request.socket.remoteAddress) || "").replace(
    /^::ffff:/,
    ""
  );
  return address === "::1" || /^127\./.test(address);
}

function send(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

// Compares in a time that does not depend on where the texts differ
// (Node 4 has no crypto.timingSafeEqual). An empty secret never matches.
function sameSecret(expected, given) {
  var a = String(expected || "");
  var b = String(given || "");
  var difference = a.length ^ b.length;
  for (var i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return a.length > 0 && difference === 0;
}

function validPlan(plan, paths) {
  var staged = String(plan && plan.stagedPath);
  return Boolean(
    plan &&
    (plan.mode === "update" || plan.mode === "replace") &&
    typeof plan.planId === "string" &&
    /^[A-Za-z0-9._-]{1,80}$/.test(plan.planId) &&
    typeof plan.jobId === "string" &&
    /^[A-Za-z0-9._-]{1,80}$/.test(plan.jobId) &&
    /^[A-Za-z0-9]{10}$/.test(String(plan.packageId)) &&
    new RegExp("^" + plan.packageId + "\\.[A-Za-z0-9_]+$").test(String(plan.appId)) &&
    /^[0-9a-f]{64}$/.test(String(plan.stagedSha256)) &&
    /^[0-9a-f]{32}$/.test(String(plan.token)) &&
    staged.indexOf(paths.staging + "/") === 0 &&
    /^[A-Za-z0-9._-]+\.wgt$/.test(staged.slice(paths.staging.length + 1))
  );
}

// options (tests only): { sdb, shareFile, paths: { plan, dir, result,
// share, staging }, setTimeout, now }
function createUpdater(options) {
  var settings = options || {};
  // helper-build.cjs copies sdb.cjs and share-file.cjs next to this file in
  // the Updater package.
  var sdbClient = settings.sdb || require("./sdb.cjs");
  var shareFile = settings.shareFile || require("./share-file.cjs");
  var paths = settings.paths || DEFAULT_PATHS;
  var wait = settings.setTimeout || setTimeout;
  var now =
    settings.now ||
    function () {
      return Date.now();
    };
  var state = { step: "starting", tag: null, mode: null, errorCode: null, strings: null };
  var running = false;
  var current = null;

  function setStep(step, errorCode) {
    state.step = step;
    state.errorCode = errorCode || null;
  }

  function readJson(filePath) {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (_) {
      return null;
    }
  }

  function progressPath() {
    return paths.dir + "/progress.json";
  }

  function carryPath(plan) {
    return paths.share + "/carry-" + plan.packageId + ".json";
  }

  function readPlan() {
    var plan = readJson(paths.plan);
    if (!validPlan(plan, paths)) return null;
    // Progress of this very plan from a run that failed half-way.
    var progress = readJson(progressPath());
    plan.uninstalled = Boolean(progress && progress.planId === plan.planId && progress.uninstalled);
    return plan;
  }

  function writeOwn(filePath, value) {
    try {
      shareFile.ensureDir(paths.dir);
      shareFile.writeFile(filePath, JSON.stringify(value), PRIVATE_FILE_MODE);
    } catch (_) {
      // Nuvio then reports the outcome from its own version number.
    }
  }

  function removeFile(filePath) {
    try {
      fs.unlinkSync(filePath);
    } catch (_) {
      // Already gone, or Nuvio's file: Nuvio removes it on its next start.
    }
  }

  // The data Nuvio carries across this replace: saved for this plan's job,
  // and not older than a day.
  function carryReady(plan) {
    var carry = readJson(carryPath(plan));
    return Boolean(
      carry &&
      carry.packageId === plan.packageId &&
      carry.jobId === plan.jobId &&
      now() - Number(carry.createdAt) < CARRY_MAX_AGE_MS
    );
  }

  function dropCarryIfExpired(plan) {
    var carry = readJson(carryPath(plan));
    if (carry && !(now() - Number(carry.createdAt) < CARRY_MAX_AGE_MS)) {
      removeFile(carryPath(plan));
    }
  }

  function stagedMatches(plan) {
    try {
      var digest = crypto.createHash("sha256").update(fs.readFileSync(plan.stagedPath));
      return digest.digest("hex") === plan.stagedSha256;
    } catch (_) {
      return false;
    }
  }

  function packageCommand(command, timeoutMs, callback) {
    sdbClient.packageCommand(command, { timeoutMs: timeoutMs }, function (error, result) {
      callback(result && result.ok ? null : (result && result.code) || "INSTALL_FAILED");
    });
  }

  function writeResult(plan, ok, code) {
    writeOwn(paths.result, {
      packageId: plan.packageId,
      planId: plan.planId,
      tag: plan.tag,
      mode: plan.mode,
      ok: ok,
      code: code,
      at: now()
    });
  }

  function fail(plan, code) {
    running = false;
    // Nuvio is still installed with its data, so nothing needs carrying.
    if (!plan.uninstalled) removeFile(carryPath(plan));
    writeResult(plan, false, code);
    setStep("failed", code);
  }

  function finish(plan) {
    writeResult(plan, true, null);
    removeFile(progressPath());
    removeFile(plan.stagedPath);
    setStep("opening");
    packageCommand("0 was_execute " + plan.appId, LAUNCH_TIMEOUT_MS, function () {
      wait(function () {
        setStep("done");
        // Removing this package ends this service, so it is the last step.
        packageCommand("0 vd_appuninstall " + OWN_PACKAGE_ID, PACKAGE_TIMEOUT_MS, function () {});
      }, SELF_REMOVE_DELAY_MS);
    });
  }

  function install(plan) {
    setStep("installing");
    // The staged file sits in a folder other apps can write to.
    if (!stagedMatches(plan)) {
      fail(plan, "DAMAGED_PACKAGE");
      return;
    }
    packageCommand(
      "0 vd_appinstall " + plan.packageId + " " + plan.stagedPath,
      PACKAGE_TIMEOUT_MS,
      function (code) {
        if (code) fail(plan, code);
        else finish(plan);
      }
    );
  }

  function run() {
    if (running) return;
    var plan = readPlan();
    if (!plan) {
      setStep("failed", "PLAN_MISSING");
      return;
    }
    // The plan is built into this package and stays after it succeeded: run
    // again (a second start of this service), it would find the staged
    // package gone and overwrite the good result with a failure.
    var done = readJson(paths.result);
    if (done && done.ok === true && done.planId === plan.planId) {
      setStep("done");
      return;
    }
    running = true;
    current = plan;
    state.tag = plan.tag;
    state.mode = plan.mode;
    state.strings = plan.strings || null;
    dropCarryIfExpired(plan);
    if (plan.mode !== "replace" || plan.uninstalled) {
      install(plan);
      return;
    }
    // Uninstalling wipes Nuvio's data: only with the data saved for this
    // very update, and the package to install intact.
    if (!carryReady(plan)) {
      fail(plan, "CARRY_MISSING");
      return;
    }
    if (!stagedMatches(plan)) {
      fail(plan, "DAMAGED_PACKAGE");
      return;
    }
    setStep("uninstalling");
    packageCommand("0 vd_appuninstall " + plan.packageId, PACKAGE_TIMEOUT_MS, function (code) {
      if (code) {
        fail(plan, code);
        return;
      }
      // A retry after a failed install must not uninstall again.
      plan.uninstalled = true;
      writeOwn(progressPath(), { planId: plan.planId, uninstalled: true });
      install(plan);
    });
  }

  // The user gave up after a failure: the carried data serves no retry.
  function close() {
    if (state.step === "failed" && current) removeFile(carryPath(current));
  }

  function handle(request, response) {
    if (
      !isLoopback(request) ||
      /^https?:/i.test(String(request.headers.origin || "")) ||
      request.headers[PLUGIN_FETCH_HEADER] !== undefined
    ) {
      send(response, 403, { returnValue: false });
      return;
    }
    var route = String(request.url || "").split("?")[0];
    var given = /[?&]token=([^&]*)/.exec(String(request.url || ""));
    // Retry and Close act on the plan: only for the page built with its
    // token (helper-build.cjs), never another app that reaches the port.
    if (
      (route === "/retry" || route === "/close") &&
      !(current && sameSecret(current.token, given ? given[1] : ""))
    ) {
      send(response, 403, { returnValue: false });
      return;
    }
    if (route === "/state" && request.method === "GET") {
      send(response, 200, {
        returnValue: true,
        step: state.step,
        tag: state.tag,
        mode: state.mode,
        errorCode: state.errorCode,
        strings: state.strings
      });
    } else if (route === "/retry" && request.method === "POST") {
      run();
      send(response, 200, { returnValue: true });
    } else if (route === "/close" && request.method === "POST") {
      close();
      send(response, 200, { returnValue: true });
    } else {
      send(response, 404, { returnValue: false });
    }
  }

  return {
    handle: handle,
    run: run,
    state: function () {
      return state;
    }
  };
}

var updater = null;
var server = null;

// Only the instance that holds the port runs the plan. The page may start
// the service more than once (Tizen 9 acknowledges a start that has not
// run yet, so the next method is tried), and two instances must never
// install at the same time.
// options (tests only): { updater, port }
function start(options) {
  var settings = options || {};
  if (!updater) updater = settings.updater || createUpdater();
  if (server) {
    updater.run();
    return;
  }
  server = http.createServer(updater.handle);
  server.on("error", function () {
    // Another instance holds the port, and the plan.
    server = null;
  });
  server.listen(settings.port === undefined ? PORT : settings.port, function () {
    updater.run();
  });
}

function stop() {
  if (server) server.close();
  server = null;
}

module.exports.createUpdater = createUpdater;
module.exports.onStart = function () {
  start();
};
module.exports.start = start;
module.exports.onStop = stop;
module.exports.onExit = stop;
