"use strict";

// The /app-update route of the Plugin Service: checks what the TV needs,
// prepares a signed update and hands its install to the Nuvio Updater.
//
//   readiness                 what is missing, and update or replace mode
//   start { tag, confirmReplace, known }   download, verify and sign; one job at a time
//   status { jobId } / cancel { jobId }
//   install { jobId, strings }      build and start the Nuvio Updater
//   result-take               the Updater's result, once
//   carry-put { jobId, data } / carry-take   data kept across a replace, with
//                             the signing identity Nuvio keeps privately
//   identity-begin { strings, keys } / identity-status / identity-cancel
//                             create a signing identity after a Samsung sign-in
//
// The package id and the running version come from the installed
// config.xml, never from the caller. Whether an update replaces the install
// (wiping its data) is decided here: a replace job needs the caller's
// confirmation, the data carried for that very job before the Updater is
// built, and the Updater checks the carry again before it uninstalls.

var crypto = require("crypto");
var fs = require("fs");
var path = require("path");
var helperBuild = require("./helper-build.cjs");
var identityModule = require("./identity.cjs");
var readiness = require("./readiness.cjs");
var release = require("./release.cjs");
var sdb = require("./sdb.cjs");
var shareFile = require("./share-file.cjs");
var signInModule = require("./sign-in.cjs");
var wgtSign = require("./wgt-sign.cjs");
var wgtZip = require("./wgt-zip.cjs");

var STAGING_DIR = "/home/owner/share/tmp/sdk_tools";
var SHARE_DIR = "/home/owner/share/nuvio";
var PRIVATE_FILE_MODE = 384; // 0600
// The carry holds every account token in a folder every app of this user
// can read: it is given out once, and dropped after a day.
var CARRY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
var CARRY_MAX_BYTES = 8 * 1024 * 1024;
var UPDATER_RESULT_PATH = "/home/owner/share/nuvio-updater/result.json";
// A result older than this belongs to an earlier update.
var RESULT_MAX_AGE_MS = 60 * 60 * 1000;
// A handoff with no result after this long no longer blocks a new start:
// the Updater did not run, or Nuvio was reopened over it.
var HANDOFF_RELEASE_MS = 10 * 60 * 1000;
var PACKAGE_TIMEOUT_MS = 180000;
var LAUNCH_TIMEOUT_MS = 30000;

var ERROR_CODES = [
  "NOT_READY",
  "REPLACE_NOT_CONFIRMED",
  "NO_RELEASE",
  "NO_UPDATE_SOURCE",
  "NOT_NEWER",
  "NO_TIZEN_ASSET",
  "RELEASE_UNVERIFIED",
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
  "CARRY_MISSING",
  "INSTALL_BUSY",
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

// The staging folder belongs to the TV's installer tools, so it is used as
// it is; files in it are still written with shareFile and hashed.
function ensureStagingDir(dir) {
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

var removeFile = shareFile.removeFile;

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

// A failure line in what the TV answered, as opposed to an answer cut short.
function launchFailed(result) {
  return /launch failed|not installed|error/i.test(String(result.output || ""));
}

function errorCode(error, fallback) {
  var code = error && error.code;
  return ERROR_CODES.indexOf(code) >= 0 ? code : fallback;
}

// What the app's own release listing said about the Tizen package.
function knownAsset(value) {
  if (!value || typeof value !== "object") return null;
  return {
    size: Number(value.size) || null,
    sha256: typeof value.sha256 === "string" ? value.sha256 : null
  };
}

// deps (tests only): { packageDir, stagingDir, shareDir, checkReadiness,
// resolveRelease, downloadAsset, checkArchive, verifyWgt, findIdentity, signWgt,
// buildHelperWgt, sdb, updaterResultPath, now, signIn, identityPath() }
function createAppUpdate(deps) {
  var settings = deps || {};
  var packageDir = settings.packageDir || identityModule.defaultPackageDir();
  var stagingDir = settings.stagingDir || STAGING_DIR;
  var shareDir = settings.shareDir || SHARE_DIR;
  var checkReadiness = settings.checkReadiness || readiness.checkReadiness;
  var resolveRelease = settings.resolveRelease || release.resolveRelease;
  var downloadAsset = settings.downloadAsset || release.downloadAsset;
  var checkArchive = settings.checkArchive || wgtZip.checkArchive;
  var verifyWgt = settings.verifyWgt || release.verifyWgt;
  var findIdentity = settings.findIdentity || identityModule.findIdentity;
  var signWgt = settings.signWgt || wgtSign.signWgt;
  var buildHelperWgt = settings.buildHelperWgt || helperBuild.buildHelperWgt;
  var sdbClient = settings.sdb || sdb;
  var updaterResultPath = settings.updaterResultPath || UPDATER_RESULT_PATH;
  var signIn = settings.signIn || signInModule.createSignIn();
  var identityPath =
    settings.identityPath ||
    function () {
      return identityModule.nuvioIdentityPath({ packageDir: packageDir });
    };
  var now =
    settings.now ||
    function () {
      return Date.now();
    };
  var helperPath = stagingDir + "/nuvio-updater.wgt";
  var job = null;
  var jobCounter = 0;
  // Starts that came in while one waited for readiness, run after it.
  var startQueue = null;
  // The author certificate the TV refused for this install (see readiness).
  var refusedAuthorCert = null;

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

  function ownPackageId() {
    try {
      return readInstalledApp(packageDir).packageId;
    } catch (_) {
      return "";
    }
  }

  // Named after the package, so a test build next to the real Nuvio keeps
  // its own carry.
  function carryPath() {
    return shareDir + "/carry-" + ownPackageId() + ".json";
  }

  function readJsonFile(filePath) {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (_) {
      return null;
    }
  }

  function readText(filePath) {
    try {
      return filePath ? fs.readFileSync(filePath, "utf8") : null;
    } catch (_) {
      return null;
    }
  }

  // The reinstalled Nuvio gets back the identity its update was signed
  // with, so its next update is an update again, not another replace.
  function restoreIdentity(text) {
    var target = identityPath();
    if (!target) return;
    try {
      shareFile.writeFile(target, text, PRIVATE_FILE_MODE);
    } catch (_) {
      // A new identity can be made from the TV again.
    }
  }

  function dropCarry() {
    removeFile(carryPath());
  }

  // Checked on every call: the file's age, without reading its 8 MB.
  function dropExpiredCarry() {
    try {
      if (!(now() - fs.statSync(carryPath()).mtime.getTime() < CARRY_MAX_AGE_MS)) dropCarry();
    } catch (_) {
      // No carry.
    }
  }

  function carryFor(current) {
    var carry = readJsonFile(carryPath());
    return Boolean(
      carry &&
      carry.packageId === current.installed.packageId &&
      carry.jobId === current.id &&
      carry.version === current.version
    );
  }

  function failJob(current, code) {
    if (current.state !== "running" && current.state !== "staged") return;
    var wasRunning = current.state === "running";
    current.state = code === "CANCELLED" ? "cancelled" : "failed";
    current.errorCode = code;
    if (wasRunning) {
      current.signal.aborted = true;
      if (typeof current.signal.onabort === "function") current.signal.onabort();
    }
    removeFile(current.stagedPath);
    removeFile(current.stagedPath + ".part");
    dropCarry();
  }

  function identityFor() {
    return findIdentity({
      installedAuthorCert: identityModule.readInstalledAuthorCert(packageDir)
    });
  }

  function ownResult() {
    var result = readJsonFile(updaterResultPath);
    if (!result || !(now() - Number(result.at) < RESULT_MAX_AGE_MS)) return null;
    return result.packageId === ownPackageId() ? result : null;
  }

  // The TV refused the update's author: the installed app was signed by
  // someone else even though its certificate could not be read. Readiness
  // then asks for a replace with this identity (design 14.5).
  function rememberRefusal(result) {
    if (!result || result.code !== "INSTALL_REFUSED_AUTHOR") return;
    var signing = identityFor();
    refusedAuthorCert = signing.identity ? signing.identity.author.chain[0] : null;
  }

  // Nuvio was reopened (or never left) after a handoff: the Updater's result
  // ends the job, or enough time without one.
  function settleHandOff() {
    if (!job || job.state !== "handed-off") return;
    var result = ownResult();
    if (result && result.planId === job.planId) {
      job.state = result.ok ? "done" : "failed";
      job.errorCode = result.ok ? null : result.code || "INSTALL_FAILED";
      rememberRefusal(result);
    } else if (now() - job.handedOffAt > HANDOFF_RELEASE_MS) {
      job.state = "failed";
      job.errorCode = "LOST";
    } else {
      return;
    }
    // Nuvio is still installed with its data.
    removeFile(job.stagedPath);
    dropCarry();
  }

  function sign(current, installed, found, wgt) {
    var verdict = verifyWgt(wgt, { packageId: installed.packageId, tag: found.tag });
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
    var signed;
    try {
      signed = signWgt(wgt, signing.identity);
      shareFile.writeFile(current.stagedPath, signed);
    } catch (signError) {
      failJob(current, signError && signError.code === "ENOSPC" ? "NO_SPACE" : "SIGN_FAILED");
      return;
    }
    current.stagedSha256 = sha256(signed);
    current.identity = signing.identity;
    current.version = found.version;
    current.state = "staged";
    current.step = "staged";
  }

  function prepare(current, installed, known) {
    current.step = "resolve";
    resolveRelease(
      { tag: current.tag, currentVersion: installed.version, known: known },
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
          ensureStagingDir(stagingDir);
        } catch (_) {
          failJob(current, "INSTALL_STAGING_FAILED");
          return;
        }
        downloadAsset(
          found.asset,
          current.stagedPath,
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
            var wgt;
            try {
              wgt = fs.readFileSync(current.stagedPath);
            } catch (_) {
              // A throw here would end the whole Plugin Service.
              failJob(current, "DAMAGED_PACKAGE");
              return;
            }
            // Every entry is unpacked once as a stream first, so verify and
            // sign never unpack more than the package declares.
            checkArchive(wgt, function (archiveError) {
              if (current.state !== "running") return;
              if (archiveError) {
                failJob(current, "DAMAGED_PACKAGE");
                return;
              }
              sign(current, installed, found, wgt);
            });
          }
        );
      }
    );
  }

  function readinessOptions() {
    return { packageDir: packageDir, refusedAuthorCert: refusedAuthorCert };
  }

  function start(payload, reply) {
    if (startQueue) {
      // Another start waits for readiness: decide once it has a job.
      startQueue.push(function () {
        start(payload, reply);
      });
      return;
    }
    settleHandOff();
    var tag = String(payload.tag || "");
    // The install still runs: a new download would overwrite the package the
    // TV is installing.
    if (job && (job.state === "installing" || job.state === "handed-off")) {
      reply(409, { returnValue: false, errorCode: "INSTALL_BUSY" });
      return;
    }
    // A job for another release gives way to the one asked for.
    if (job && (job.state === "running" || job.state === "staged") && job.tag !== tag) {
      failJob(job, "CANCELLED");
    }
    if (job && (job.state === "running" || job.state === "staged")) {
      if (job.mode === "replace" && payload.confirmReplace !== true) {
        reply(409, { returnValue: false, errorCode: "REPLACE_NOT_CONFIRMED", mode: "replace" });
        return;
      }
      reply(200, publicJob(job));
      return;
    }
    var installed = readInstalledApp(packageDir);
    startQueue = [];
    function finishStart(status, body) {
      var waiting = startQueue;
      startQueue = null;
      reply(status, body);
      waiting.forEach(function (run) {
        run();
      });
    }
    checkReadiness(readinessOptions(), function (error, ready) {
      if (error || !ready.ready) {
        var firstFailed =
          ready &&
          ready.checks.filter(function (check) {
            return check.ok === false;
          })[0];
        finishStart(409, {
          returnValue: false,
          errorCode: "NOT_READY",
          check: firstFailed ? firstFailed.id : null
        });
        return;
      }
      if (ready.mode === "replace" && payload.confirmReplace !== true) {
        finishStart(409, {
          returnValue: false,
          errorCode: "REPLACE_NOT_CONFIRMED",
          mode: "replace"
        });
        return;
      }
      jobCounter += 1;
      var id = String(now()) + "-" + jobCounter;
      job = {
        id: id,
        state: "running",
        step: "resolve",
        mode: ready.mode,
        tag: tag,
        receivedBytes: 0,
        totalBytes: null,
        verifiedDigest: null,
        errorCode: null,
        signal: { aborted: false, onabort: null },
        installed: installed,
        // Its own file: a cancelled job's download can never land in the
        // next job's package.
        stagedPath: stagingDir + "/nuvio-update-" + id + ".wgt"
      };
      prepare(job, installed, knownAsset(payload.known));
      finishStart(200, publicJob(job));
    });
  }

  function findJob(payload) {
    return job && job.id === String(payload.jobId || "") ? job : null;
  }

  function status(payload, reply) {
    settleHandOff();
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
    failJob(current, "CANCELLED");
    reply(200, { returnValue: true, cancelled: true });
  }

  function install(payload, reply) {
    var current = findJob(payload);
    if (!current || current.state !== "staged") {
      reply(409, { returnValue: false, errorCode: "LOST" });
      return;
    }
    // A replace wipes Nuvio's data: never without the data saved for it.
    if (current.mode === "replace" && !carryFor(current)) {
      reply(409, { returnValue: false, errorCode: "CARRY_MISSING" });
      return;
    }
    function failInstall(code, status) {
      current.state = "failed";
      current.errorCode = code;
      removeFile(current.stagedPath);
      dropCarry();
      reply(status || 500, publicJob(current));
    }
    // The staged file sits in a folder other apps can write to.
    var staged = null;
    try {
      staged = fs.readFileSync(current.stagedPath);
    } catch (_) {
      staged = null;
    }
    if (!staged || sha256(staged) !== current.stagedSha256) {
      failInstall("DAMAGED_PACKAGE");
      return;
    }
    staged = null;
    current.state = "installing";
    current.step = "helper";
    var strings = payload.strings && typeof payload.strings === "object" ? payload.strings : null;
    current.planId = current.id + "-" + crypto.randomBytes(4).toString("hex");
    // The Updater carries its plan inside its package (helper/service.cjs).
    var plan = {
      planId: current.planId,
      jobId: current.id,
      mode: current.mode,
      tag: current.tag,
      packageId: current.installed.packageId,
      appId: current.installed.appId,
      stagedPath: current.stagedPath,
      stagedSha256: current.stagedSha256,
      strings: strings,
      // Built into the Updater's page too: only that page may retry or close.
      token: crypto.randomBytes(16).toString("hex")
    };
    try {
      shareFile.writeFile(
        helperPath,
        buildHelperWgt({
          identity: current.identity,
          version: current.version,
          packageDir: packageDir,
          strings: strings,
          plan: plan
        })
      );
    } catch (_) {
      failInstall("SIGN_FAILED");
      return;
    }
    // A Nuvio Updater left by a failed run may be signed differently.
    sdbClient.packageCommand(
      "0 vd_appuninstall " + helperBuild.HELPER_PACKAGE_ID,
      { timeoutMs: PACKAGE_TIMEOUT_MS },
      function () {
        sdbClient.packageCommand(
          "0 vd_appinstall " + helperBuild.HELPER_PACKAGE_ID + " " + helperPath,
          { timeoutMs: PACKAGE_TIMEOUT_MS },
          function (error, result) {
            removeFile(helperPath);
            if (!result || !result.ok) {
              failInstall((result && result.code) || "INSTALL_FAILED");
              return;
            }
            current.step = "handoff";
            sdbClient.packageCommand(
              "0 was_execute " + helperBuild.HELPER_APP_ID,
              { timeoutMs: LAUNCH_TIMEOUT_MS },
              function (launchError, launched) {
                // The Updater coming to the front pauses Nuvio and this
                // service, which can cut the answer to was_execute short.
                // Once sdbd accepted it, the Updater has the plan: only a
                // failure the TV reported means it did not start.
                var started =
                  Boolean(launched && launched.ok) ||
                  Boolean(launched && launched.accepted && !launchFailed(launched));
                if (!started) {
                  failInstall((launched && launched.code) || "INSTALL_FAILED");
                  return;
                }
                current.state = "handed-off";
                current.handedOffAt = now();
                reply(200, publicJob(current));
              }
            );
          }
        );
      }
    );
  }

  // How the Nuvio Updater's install went, read by the reopened Nuvio. The
  // result file outlives the Updater, so only a recent one about this
  // package counts: another Nuvio package on the same TV (a test build, say)
  // may have used the Updater too. The reopened Nuvio asks for its carry
  // first, so a carry still here served no update. A job the Updater took
  // over is finished either way.
  function resultTake(payload, reply) {
    settleHandOff();
    dropCarry();
    var result = ownResult();
    rememberRefusal(result);
    if (job && job.state !== "running" && job.state !== "staged") job = null;
    if (result) {
      // An Updater whose self-removal did not happen, or that failed, is not
      // needed by a Nuvio that runs again.
      sdbClient.packageCommand(
        "0 vd_appuninstall " + helperBuild.HELPER_PACKAGE_ID,
        { timeoutMs: PACKAGE_TIMEOUT_MS },
        function () {}
      );
    }
    reply(200, { returnValue: true, result: result });
  }

  // Only for the staged replace job it names, which is what the Updater
  // and carry-take check it against.
  function carryPut(payload, reply) {
    var current = findJob(payload);
    if (!current || current.state !== "staged" || current.mode !== "replace") {
      reply(409, { returnValue: false, errorCode: "CARRY_INVALID" });
      return;
    }
    var data = typeof payload.data === "string" ? payload.data : "";
    if (!data || data.length > CARRY_MAX_BYTES) {
      reply(400, { returnValue: false, errorCode: "CARRY_INVALID" });
      return;
    }
    try {
      shareFile.ensureDir(shareDir);
      shareFile.writeFile(
        carryPath(),
        JSON.stringify({
          packageId: current.installed.packageId,
          jobId: current.id,
          version: current.version,
          createdAt: now(),
          data: data,
          // The replace wipes Nuvio's private folder, and the identity in it.
          // In the share folder from here until the reinstalled Nuvio's
          // first start, and never longer than the carry.
          identity: readText(identityPath())
        }),
        PRIVATE_FILE_MODE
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

  // The data goes out once, and only to the first start of the version it
  // was saved for, after the Updater reported this very replace done within
  // the hour. Any other carry found here is dropped unread.
  function carryTake(payload, reply) {
    var carry = readJsonFile(carryPath());
    var none = { returnValue: true, data: null };
    if (!carry) {
      reply(200, none);
      return;
    }
    dropCarry();
    var installed = readInstalledApp(packageDir);
    var result = ownResult();
    var replaced = Boolean(
      result &&
      result.ok === true &&
      result.mode === "replace" &&
      String(result.planId || "").indexOf(String(carry.jobId) + "-") === 0 &&
      release.normalizeVersion(result.tag) === installed.version
    );
    if (
      carry.packageId !== installed.packageId ||
      carry.version !== installed.version ||
      !(now() - Number(carry.createdAt) < CARRY_MAX_AGE_MS) ||
      !replaced ||
      typeof carry.data !== "string"
    ) {
      reply(200, none);
      return;
    }
    if (typeof carry.identity === "string") restoreIdentity(carry.identity);
    reply(200, { returnValue: true, data: carry.data });
  }

  function readinessAction(payload, reply) {
    checkReadiness(readinessOptions(), function (error, result) {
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
      dropExpiredCarry();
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
