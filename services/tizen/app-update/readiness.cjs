"use strict";

// What this TV needs before Nuvio can update itself, in the order a user
// fixes it: Developer Mode on, its Host PC IP set to the TV itself, sdbd
// answering, and a signing identity made for this TV. A check that cannot
// run because an earlier one failed is reported as null (skipped).

var http = require("http");
var identityModule = require("./identity.cjs");
var sdb = require("./sdb.cjs");

var DEVICE_INFO_URL = "http://127.0.0.1:8001/api/v2/";
var DEVICE_INFO_TIMEOUT_MS = 3000;
var SDB_CHECK_TIMEOUT_MS = 8000;
var LOOPBACK_DEVELOPER_IPS = { "127.0.0.1": true, "1.0.0.127": true };

function getDeviceInfo(callback) {
  var done = false;
  function finish(error, device) {
    if (done) return;
    done = true;
    callback(error, device);
  }
  var request = http.get(DEVICE_INFO_URL, function (response) {
    var chunks = [];
    response.on("data", function (chunk) {
      chunks.push(chunk);
    });
    response.on("end", function () {
      try {
        finish(null, JSON.parse(Buffer.concat(chunks).toString("utf8")).device || {});
      } catch (error) {
        finish(error);
      }
    });
    response.on("error", finish);
  });
  request.setTimeout(DEVICE_INFO_TIMEOUT_MS, function () {
    request.abort();
    finish(new Error("The TV did not report its Developer Mode settings"));
  });
  request.on("error", finish);
}

// Distributor certificate requests list the TVs they are for as subject
// alternative names "URN:tizen:deviceid=<DUID>" (tizen.js
// samsungCertificateCreator), DER uniformResourceIdentifier: [6] IA5String,
// tag 0x86, short-form length. A certificate without them is not judged.
function certificateDeviceIds(der) {
  var prefix = "URN:tizen:deviceid=";
  var text = der.toString("binary");
  var ids = [];
  var index = text.indexOf(prefix);
  while (index >= 2) {
    if (der[index - 2] === 0x86 && der[index - 1] < 0x80) {
      ids.push(text.slice(index + prefix.length, index + der[index - 1]));
    }
    index = text.indexOf(prefix, index + prefix.length);
  }
  return ids;
}

function parseDuid(output) {
  var lines = String(output || "")
    .split(/\r?\n/)
    .map(function (line) {
      return line.trim();
    })
    .filter(Boolean);
  var duid = lines[lines.length - 1] || "";
  return /^[A-Za-z0-9_-]{6,}$/.test(duid) ? duid : null;
}

// deps: { getDeviceInfo, sdbShell, findIdentity, readInstalledAuthorCert,
// packageDir }; each defaults to the real TV implementation.
function checkReadiness(deps, callback) {
  var settings = deps || {};
  var readDevice = settings.getDeviceInfo || getDeviceInfo;
  var shell = settings.sdbShell || sdb.sdbShell;
  var find = settings.findIdentity || identityModule.findIdentity;
  var readCert = settings.readInstalledAuthorCert || identityModule.readInstalledAuthorCert;
  var packageDir = settings.packageDir || identityModule.defaultPackageDir();

  var found = find({ installedAuthorCert: readCert(packageDir) });

  readDevice(function (deviceError, device) {
    var developerMode = !deviceError && String(device && device.developerMode) === "1";
    var developerIp =
      developerMode && Boolean(LOOPBACK_DEVELOPER_IPS[String(device.developerIP || "").trim()]);

    function complete(sdbOk, duid) {
      var hasIdentity = Boolean(found.identity);
      var deviceIds = hasIdentity ? certificateDeviceIds(found.identity.distributor.chain[0]) : [];
      var deviceOk = null;
      if (hasIdentity && duid && deviceIds.length) deviceOk = deviceIds.indexOf(duid) >= 0;
      var matches = hasIdentity ? found.matchesInstalled : null;
      var checks = [
        { id: "developer-mode", ok: developerMode },
        { id: "developer-ip", ok: developerMode ? developerIp : null },
        { id: "sdbd", ok: developerIp ? sdbOk : null },
        { id: "identity", ok: hasIdentity },
        { id: "identity-device", ok: deviceOk },
        { id: "identity-matches", ok: matches }
      ];
      var ready =
        developerMode && developerIp && sdbOk === true && hasIdentity && deviceOk !== false;
      callback(null, {
        ready: ready,
        mode: ready ? (matches === false ? "replace" : "update") : null,
        checks: checks,
        identity: {
          source: found.source,
          matchesInstalled: found.matchesInstalled,
          problems: found.problems
        },
        duid: duid || null
      });
    }

    if (!developerIp) {
      complete(null, null);
      return;
    }
    shell("0 getduid", { timeoutMs: SDB_CHECK_TIMEOUT_MS }, function (sdbError, output) {
      var duid = sdbError ? null : parseDuid(output);
      complete(Boolean(duid), duid);
    });
  });
}

module.exports = {
  certificateDeviceIds: certificateDeviceIds,
  checkReadiness: checkReadiness,
  getDeviceInfo: getDeviceInfo,
  parseDuid: parseDuid
};
