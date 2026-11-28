/* global module, require */
"use strict";

// Nuvio Updater service. Nuvio cannot outlive the install of its own
// package, so it hands the install to this small package: uninstall Nuvio
// first when the signing certificate changes, install the staged update,
// record the result, open Nuvio again, then remove this package. On failure
// the package stays so the user can try again.
//
// Starting the Updater puts Nuvio in the background, where the TV freezes
// its page and its services. Nuvio therefore writes the plan before it
// starts the Updater, and reads the result after it is opened again; both
// are files under /home/owner/share, which every app of this user can read.

var fs = require("fs");
var http = require("http");

var PORT = 2713;
var DEFAULT_PATHS = {
  plan: "/home/owner/share/nuvio/update-plan.json",
  dir: "/home/owner/share/nuvio-updater",
  result: "/home/owner/share/nuvio-updater/result.json"
};
var OWN_PACKAGE_ID = "NuvioUpdtr";
var PACKAGE_TIMEOUT_MS = 180000;
var LAUNCH_TIMEOUT_MS = 30000;
// Time for the reopened Nuvio to start before this package removes itself.
var SELF_REMOVE_DELAY_MS = 15000;
var PRIVATE_FILE_MODE = 384; // 0600
var STAGED_PATH_PATTERN = /^\/home\/owner\/share\/tmp\/sdk_tools\/[A-Za-z0-9._-]+\.wgt$/;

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

function validPlan(plan) {
  return Boolean(
    plan &&
    (plan.mode === "update" || plan.mode === "replace") &&
    /^[A-Za-z0-9]{10}$/.test(String(plan.packageId)) &&
    new RegExp("^" + plan.packageId + "\\.[A-Za-z0-9_]+$").test(String(plan.appId)) &&
    STAGED_PATH_PATTERN.test(String(plan.stagedPath))
  );
}

// options (tests only): { sdb, paths: { plan, dir, result }, setTimeout }
function createUpdater(options) {
  var settings = options || {};
  // helper-build.cjs copies sdb.cjs next to this file in the Updater package.
  var sdbClient = settings.sdb || require("./sdb.cjs");
  var paths = settings.paths || DEFAULT_PATHS;
  var wait = settings.setTimeout || setTimeout;
  var state = { step: "starting", tag: null, mode: null, errorCode: null, strings: null };
  var running = false;

  function setStep(step, errorCode) {
    state.step = step;
    state.errorCode = errorCode || null;
  }

  function readPlan() {
    var plan = null;
    try {
      plan = JSON.parse(fs.readFileSync(paths.plan, "utf8"));
    } catch (_) {
      plan = null;
    }
    // Progress of a run that failed half-way (see `uninstalled`) is kept here.
    try {
      var own = JSON.parse(fs.readFileSync(paths.dir + "/plan.json", "utf8"));
      if (plan && own && own.tag === plan.tag && own.mode === plan.mode) plan = own;
    } catch (_) {
      // First run of this plan.
    }
    return validPlan(plan) ? plan : null;
  }

  function writeOwn(name, value) {
    try {
      try {
        fs.mkdirSync(paths.dir);
      } catch (_) {
        // Already there.
      }
      fs.writeFileSync(paths.dir + "/" + name, JSON.stringify(value), {
        mode: PRIVATE_FILE_MODE
      });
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

  function packageCommand(command, timeoutMs, callback) {
    sdbClient.packageCommand(command, { timeoutMs: timeoutMs }, function (error, result) {
      callback(result && result.ok ? null : (result && result.code) || "INSTALL_FAILED");
    });
  }

  function fail(plan, code) {
    running = false;
    writeOwn("result.json", {
      packageId: plan.packageId,
      tag: plan.tag,
      ok: false,
      code: code,
      at: Date.now()
    });
    setStep("failed", code);
  }

  function finish(plan) {
    writeOwn("result.json", {
      packageId: plan.packageId,
      tag: plan.tag,
      ok: true,
      code: null,
      at: Date.now()
    });
    removeFile(paths.dir + "/plan.json");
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
    running = true;
    state.tag = plan.tag;
    state.mode = plan.mode;
    state.strings = plan.strings || null;
    if (plan.mode !== "replace" || plan.uninstalled) {
      install(plan);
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
      writeOwn("plan.json", plan);
      install(plan);
    });
  }

  function handle(request, response) {
    if (!isLoopback(request) || /^https?:/i.test(String(request.headers.origin || ""))) {
      send(response, 403, { returnValue: false });
      return;
    }
    if (request.url === "/state" && request.method === "GET") {
      send(response, 200, {
        returnValue: true,
        step: state.step,
        tag: state.tag,
        mode: state.mode,
        errorCode: state.errorCode,
        strings: state.strings
      });
    } else if (request.url === "/retry" && request.method === "POST") {
      run();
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

function start() {
  if (!updater) updater = createUpdater();
  if (!server) {
    server = http.createServer(updater.handle);
    server.on("error", function () {
      server = null;
    });
    server.listen(PORT);
  }
  updater.run();
}

function stop() {
  if (server) server.close();
  server = null;
}

module.exports.createUpdater = createUpdater;
module.exports.onStart = start;
module.exports.onStop = stop;
module.exports.onExit = stop;
