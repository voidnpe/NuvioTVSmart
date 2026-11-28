"use strict";

// The /app-update route of the Plugin Service: checks what the TV needs,
// prepares a signed update and hands its install to the Nuvio Updater.
//
//   readiness                 what is missing, and update or replace mode
//   start { tag, confirmReplace }   download, verify and sign; one job at a time
//   status { jobId } / cancel { jobId }
//   install { jobId, strings }      build and start the Nuvio Updater
//   result-take               the Updater's result, once
//   carry-put { tag, data } / carry-take { version }   data kept across a replace
//   identity-begin { strings, keys } / identity-status / identity-cancel
//                             create a signing identity after a Samsung sign-in
//
// The package id and the running version come from the installed
// config.xml, never from the caller.

var fs = require("fs");
var path = require("path");
var helperBuild = require("./helper-build.cjs");
var identityModule = require("./identity.cjs");
var readiness = require("./readiness.cjs");
var release = require("./release.cjs");
var sdb = require("./sdb.cjs");
var signInModule = require("./sign-in.cjs");
var wgtSign = require("./wgt-sign.cjs");

var STAGING_DIR = "/home/owner/share/tmp/sdk_tools";
var SHARE_DIR = "/home/owner/share/nuvio";
var PRIVATE_FILE_MODE = 384; // 0600
var CARRY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
var CARRY_MAX_BYTES = 8 * 1024 * 1024;
var UPDATER_RESULT_PATH = "/home/owner/share/nuvio-updater/result.json";
// A result older than this belongs to an earlier update.
var RESULT_MAX_AGE_MS = 60 * 60 * 1000;
var PACKAGE_TIMEOUT_MS = 180000;

var ERROR_CODES = [
  "NOT_READY",
  "REPLACE_NOT_CONFIRMED",
  "NO_RELEASE",
  "NOT_NEWER",
  "NO_TIZEN_ASSET",
  "REDIRECT_BLOCKED",
  "DOWNLOAD_FAILED",
  "DIGEST_MISMATCH",
  "NO_SPACE",
  "DAMAGED_PACKAGE",
  "WRONG_PACKAGE",
  "WRONG_VERSION",
  "MISSING_SERVICES",
  "SIGN_FAILED",
  "INSTALL_FAILED",
  "INSTALL_REFUSED_AUTHOR",
  "INSTALL_REFUSED_CERT",
  "INSTALL_REFUSED_PLATFORM",
  "INSTALL_STAGING_FAILED",
  "SDB_UNREACHABLE",
  "SDB_CLOSED",
  "SDB_TIMEOUT",
  "CARRY_INVALID",
  "CANCELLED",
  "LOST"
];

function readInstalledApp(packageDir) {
  var config = fs.readFileSync(path.join(packageDir, "config.xml"), "utf8");
  var application = /<tizen:application\b[^>]*>/.exec(config);
  var widget = /<widget\b[^>]*>/.exec(config);
  function attribute(element, name) {
    var match = element && new RegExp("\\s" + name + '="([^"]*)"').exec(element[0]);
    return match ? match[1] : "";
  }
  return {
    packageId: attribute(application, "package"),
    appId: attribute(application, "id"),
    version: attribute(widget, "version")
  };
}

function ensureDir(dir) {
  try {
    fs.mkdirSync(path.dirname(dir));
  } catch (_) {
    // The parent usually exists already.
  }
  try {
    fs.mkdirSync(dir);
  } catch (error) {
    if (!error || error.code !== "EEXIST") throw error;
  }
}

function removeFile(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (_) {
    // Already gone.
  }
}

// A failure line in what the TV answered, as opposed to an answer cut short.
function launchFailed(result) {
  return /launch failed|not installed|error/i.test(String(result.output || ""));
}

function errorCode(error, fallback) {
  var code = error && error.code;
  return ERROR_CODES.indexOf(code) >= 0 ? code : fallback;
}

// deps (tests only): { packageDir, stagingDir, shareDir, checkReadiness,
// resolveRelease, downloadAsset, verifyWgt, findIdentity, signWgt, buildHelperWgt, sdb,
// updaterResultPath, now, signIn }
function createAppUpdate(deps) {
  var settings = deps || {};
  var packageDir = settings.packageDir || identityModule.defaultPackageDir();
  var stagingDir = settings.stagingDir || STAGING_DIR;
  var shareDir = settings.shareDir || SHARE_DIR;
  var checkReadiness = settings.checkReadiness || readiness.checkReadiness;
  var resolveRelease = settings.resolveRelease || release.resolveRelease;
  var downloadAsset = settings.downloadAsset || release.downloadAsset;
  var verifyWgt = settings.verifyWgt || release.verifyWgt;
  var findIdentity = settings.findIdentity || identityModule.findIdentity;
  var signWgt = settings.signWgt || wgtSign.signWgt;
  var buildHelperWgt = settings.buildHelperWgt || helperBuild.buildHelperWgt;
  var sdbClient = settings.sdb || sdb;
  var updaterResultPath = settings.updaterResultPath || UPDATER_RESULT_PATH;
  var signIn = settings.signIn || signInModule.createSignIn();
  var now =
    settings.now ||
    function () {
      return Date.now();
    };
  var paths = {
    staged: stagingDir + "/nuvio-update.wgt",
    helper: stagingDir + "/nuvio-updater.wgt",
    plan: shareDir + "/update-plan.json",
    carry: shareDir + "/carry.json"
  };
  var job = null;
  var jobCounter = 0;

  function publicJob(current) {
    return {
      returnValue: true,
      jobId: current.id,
      state: current.state,
      step: current.step,
      mode: current.mode,
      tag: current.tag,
      receivedBytes: current.receivedBytes,
      totalBytes: current.totalBytes,
      verifiedDigest: current.verifiedDigest,
      errorCode: current.errorCode
    };
  }

  function failJob(current, code) {
    if (current.state !== "running" && current.state !== "staged") return;
    current.state = code === "CANCELLED" ? "cancelled" : "failed";
    current.errorCode = code;
    removeFile(paths.staged);
    removeFile(paths.staged + ".part");
  }

  function identityFor() {
    return findIdentity({
      installedAuthorCert: identityModule.readInstalledAuthorCert(packageDir)
    });
  }

  function prepare(current, installed) {
    current.step = "resolve";
    resolveRelease(
      { tag: current.tag, currentVersion: installed.version },
      function (error, found) {
        if (current.state !== "running") return;
        if (error) {
          failJob(current, errorCode(error, "NO_RELEASE"));
          return;
        }
        current.verifiedDigest = found.verifiedDigest;
        current.totalBytes = found.asset.size;
        current.step = "download";
        try {
          ensureDir(stagingDir);
        } catch (_) {
          failJob(current, "INSTALL_STAGING_FAILED");
          return;
        }
        downloadAsset(
          found.asset,
          paths.staged,
          {
            signal: current.signal,
            onProgress: function (received, total) {
              current.receivedBytes = received;
              current.totalBytes = total;
            }
          },
          function (downloadError) {
            if (current.state !== "running") return;
            if (downloadError) {
              failJob(current, errorCode(downloadError, "DOWNLOAD_FAILED"));
              return;
            }
            current.step = "verify";
            var wgt = fs.readFileSync(paths.staged);
            var verdict = verifyWgt(wgt, {
              packageId: installed.packageId,
              tag: found.tag
            });
            if (!verdict.ok) {
              failJob(current, verdict.code);
              return;
            }
            current.step = "sign";
            var signing = identityFor();
            if (!signing.identity) {
              failJob(current, "NOT_READY");
              return;
            }
            try {
              fs.writeFileSync(paths.staged, signWgt(wgt, signing.identity));
            } catch (signError) {
              failJob(
                current,
                signError && signError.code === "ENOSPC" ? "NO_SPACE" : "SIGN_FAILED"
              );
              return;
            }
            current.identity = signing.identity;
            current.version = found.version;
            current.state = "staged";
            current.step = "staged";
          }
        );
      }
    );
  }

  function start(payload, reply) {
    if (job && (job.state === "running" || job.state === "staged")) {
      reply(200, publicJob(job));
      return;
    }
    var installed = readInstalledApp(packageDir);
    checkReadiness({ packageDir: packageDir }, function (error, ready) {
      if (error || !ready.ready) {
        var firstFailed =
          ready &&
          ready.checks.filter(function (check) {
            return check.ok === false;
          })[0];
        reply(409, {
          returnValue: false,
          errorCode: "NOT_READY",
          check: firstFailed ? firstFailed.id : null
        });
        return;
      }
      if (ready.mode === "replace" && payload.confirmReplace !== true) {
        reply(409, { returnValue: false, errorCode: "REPLACE_NOT_CONFIRMED", mode: "replace" });
        return;
      }
      jobCounter += 1;
      job = {
        id: String(Date.now()) + "-" + jobCounter,
        state: "running",
        step: "resolve",
        mode: ready.mode,
        tag: String(payload.tag || ""),
        receivedBytes: 0,
        totalBytes: null,
        verifiedDigest: null,
        errorCode: null,
        signal: { aborted: false, onabort: null },
        installed: installed
      };
      prepare(job, installed);
      reply(200, publicJob(job));
    });
  }

  function findJob(payload) {
    return job && job.id === String(payload.jobId || "") ? job : null;
  }

  function status(payload, reply) {
    var current = findJob(payload);
    if (!current) {
      reply(200, {
        returnValue: true,
        jobId: payload.jobId || null,
        state: "lost",
        errorCode: "LOST"
      });
      return;
    }
    reply(200, publicJob(current));
  }

  function cancel(payload, reply) {
    var current = findJob(payload);
    if (!current || (current.state !== "running" && current.state !== "staged")) {
      reply(200, { returnValue: true, cancelled: false });
      return;
    }
    if (current.state === "running") {
      current.signal.aborted = true;
      if (typeof current.signal.onabort === "function") current.signal.onabort();
    }
    failJob(current, "CANCELLED");
    reply(200, { returnValue: true, cancelled: true });
  }

  function install(payload, reply) {
    var current = findJob(payload);
    if (!current || current.state !== "staged") {
      reply(409, { returnValue: false, errorCode: "LOST" });
      return;
    }
    current.state = "installing";
    current.step = "helper";
    var helperWgt;
    try {
      ensureDir(shareDir);
      helperWgt = buildHelperWgt({
        identity: current.identity,
        version: current.version,
        packageDir: packageDir
      });
      fs.writeFileSync(paths.helper, helperWgt);
    } catch (_) {
      current.state = "failed";
      current.errorCode = "SIGN_FAILED";
      reply(500, publicJob(current));
      return;
    }
    function failInstall(code) {
      current.state = "failed";
      current.errorCode = code;
      reply(500, publicJob(current));
    }
    // A Nuvio Updater left by a failed run may be signed differently.
    sdbClient.packageCommand(
      "0 vd_appuninstall " + helperBuild.HELPER_PACKAGE_ID,
      { timeoutMs: PACKAGE_TIMEOUT_MS },
      function () {
        sdbClient.packageCommand(
          "0 vd_appinstall " + helperBuild.HELPER_PACKAGE_ID + " " + paths.helper,
          { timeoutMs: PACKAGE_TIMEOUT_MS },
          function (error, result) {
            removeFile(paths.helper);
            if (!result || !result.ok) {
              failInstall((result && result.code) || "INSTALL_FAILED");
              return;
            }
            var plan = {
              mode: current.mode,
              tag: current.tag,
              packageId: current.installed.packageId,
              appId: current.installed.appId,
              stagedPath: paths.staged,
              strings:
                payload.strings && typeof payload.strings === "object" ? payload.strings : null
            };
            // Starting the Updater puts Nuvio in the background, where the TV
            // freezes this service, so the plan is written first.
            try {
              fs.writeFileSync(paths.plan, JSON.stringify(plan), { mode: PRIVATE_FILE_MODE });
            } catch (_) {
              failInstall("INSTALL_STAGING_FAILED");
              return;
            }
            current.step = "handoff";
            sdbClient.packageCommand(
              "0 was_execute " + helperBuild.HELPER_APP_ID,
              { timeoutMs: 30000 },
              function (launchError, launched) {
                // The Updater coming to the front pauses Nuvio and this
                // service, which can cut the answer to was_execute short.
                // Once sdbd accepted it, the Updater has the plan: only a
                // failure the TV reported means it did not start.
                var started =
                  Boolean(launched && launched.ok) ||
                  Boolean(launched && launched.accepted && !launchFailed(launched));
                if (!started) {
                  removeFile(paths.plan);
                  failInstall((launched && launched.code) || "INSTALL_FAILED");
                  return;
                }
                current.state = "handed-off";
                reply(200, publicJob(current));
              }
            );
          }
        );
      }
    );
  }

  function readJsonFile(filePath) {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (_) {
      return null;
    }
  }

  // How the Nuvio Updater's install went, read by the reopened Nuvio. The
  // plan is done either way. The result file outlives the Updater, so only a
  // recent one about this package counts: another Nuvio package on the same
  // TV (a test build, say) may have used the Updater too.
  function resultTake(payload, reply) {
    removeFile(paths.plan);
    var result = readJsonFile(updaterResultPath);
    var fresh = result && now() - Number(result.at) < RESULT_MAX_AGE_MS;
    var ours = false;
    try {
      ours = Boolean(result) && result.packageId === readInstalledApp(packageDir).packageId;
    } catch (_) {
      ours = false;
    }
    reply(200, { returnValue: true, result: fresh && ours ? result : null });
  }

  function carryPut(payload, reply) {
    var data = typeof payload.data === "string" ? payload.data : "";
    if (!data || data.length > CARRY_MAX_BYTES) {
      reply(400, { returnValue: false, errorCode: "CARRY_INVALID" });
      return;
    }
    try {
      ensureDir(shareDir);
      fs.writeFileSync(
        paths.carry,
        JSON.stringify({
          version: release.normalizeVersion(payload.tag),
          createdAt: Date.now(),
          data: data
        }),
        { mode: PRIVATE_FILE_MODE }
      );
    } catch (error) {
      reply(500, {
        returnValue: false,
        errorCode: error && error.code === "ENOSPC" ? "NO_SPACE" : "CARRY_INVALID"
      });
      return;
    }
    reply(200, { returnValue: true });
  }

  // The data goes to the version it was saved for, once. An older file is
  // dropped unread.
  function carryTake(payload, reply) {
    var carry = readJsonFile(paths.carry);
    if (!carry) {
      reply(200, { returnValue: true, data: null });
      return;
    }
    var expired = !(Date.now() - Number(carry.createdAt) < CARRY_MAX_AGE_MS);
    var running = readInstalledApp(packageDir).version;
    if (expired || release.compareVersions(running, carry.version) < 0) {
      if (expired) removeFile(paths.carry);
      reply(200, { returnValue: true, data: null });
      return;
    }
    removeFile(paths.carry);
    reply(200, { returnValue: true, data: carry.data });
  }

  function readinessAction(payload, reply) {
    checkReadiness({ packageDir: packageDir }, function (error, result) {
      if (error) {
        reply(500, { returnValue: false, errorCode: "NOT_READY" });
        return;
      }
      result.returnValue = true;
      reply(200, result);
    });
  }

  var actions = {
    readiness: readinessAction,
    start: start,
    status: status,
    cancel: cancel,
    install: install,
    "result-take": resultTake,
    "carry-put": carryPut,
    "carry-take": carryTake,
    "identity-begin": signIn.begin,
    "identity-status": signIn.status,
    "identity-cancel": signIn.cancel
  };

  // reply(statusCode, body)
  return function handleAppUpdate(payload, reply) {
    var body = payload || {};
    var action = actions[String(body.action || "")];
    if (!action) {
      reply(400, { returnValue: false, errorText: "Unknown app update action" });
      return;
    }
    try {
      action(body, reply);
    } catch (error) {
      reply(500, { returnValue: false, errorText: String((error && error.message) || error) });
    }
  };
}

var defaultHandler = null;

function handleAppUpdate(payload, reply) {
  if (!defaultHandler) defaultHandler = createAppUpdate();
  defaultHandler(payload, reply);
}

module.exports = {
  ERROR_CODES: ERROR_CODES,
  createAppUpdate: createAppUpdate,
  handleAppUpdate: handleAppUpdate
};
