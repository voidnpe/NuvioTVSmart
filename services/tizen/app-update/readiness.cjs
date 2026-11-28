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

// The notAfter time of an X.509 certificate (DER) in milliseconds, or null
// when it cannot be read. Certificate > tbsCertificate > [0] version,
// serial, signature, issuer, validity { notBefore, notAfter }.
function certificateNotAfter(der) {
  function node(offset) {
    if (!der || offset + 2 > der.length) return null;
    var length = der[offset + 1];
    var start = offset + 2;
    if (length & 0x80) {
      var bytes = length & 0x7f;
      if (bytes < 1 || bytes > 3 || start + bytes > der.length) return null;
      length = 0;
      for (var i = 0; i < bytes; i += 1) length = length * 256 + der[start + i];
      start += bytes;
    }
    return start + length > der.length
      ? null
      : { tag: der[offset], start: start, end: start + length };
  }
  var certificate = node(0);
  var tbs = certificate && certificate.tag === 0x30 ? node(certificate.start) : null;
  if (!tbs || tbs.tag !== 0x30) return null;
  var field = node(tbs.start);
  if (field && field.tag === 0xa0) field = node(field.end);
  for (var skip = 0; field && skip < 3; skip += 1) field = node(field.end);
  var notBefore = field && field.tag === 0x30 ? node(field.start) : null;
  var notAfter = notBefore ? node(notBefore.end) : null;
  if (!notAfter || (notAfter.tag !== 0x17 && notAfter.tag !== 0x18)) return null;
  var text = der.toString("binary", notAfter.start, notAfter.end);
  var match = /^(\d{2}|\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(text);
  if (!match) return null;
  var year = Number(match[1]);
  // UTCTime: two-digit years 50-99 are 19xx (RFC 5280 4.1.2.5.1).
  if (match[1].length === 2) year += year >= 50 ? 1900 : 2000;
  return Date.UTC(
    year,
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6] || 0)
  );
}

function identityExpired(identity, now) {
  return [identity.author.chain[0], identity.distributor.chain[0]].some(function (leaf) {
    var notAfter = certificateNotAfter(leaf);
    return notAfter !== null && notAfter <= now;
  });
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
// packageDir, refusedAuthorCert, now }; each defaults to the real TV
// implementation. refusedAuthorCert is an author certificate the TV refused
// for an update of this install: the install was then signed by another
// author, even when its own certificate could not be read.
function checkReadiness(deps, callback) {
  var settings = deps || {};
  var readDevice = settings.getDeviceInfo || getDeviceInfo;
  var shell = settings.sdbShell || sdb.sdbShell;
  var find = settings.findIdentity || identityModule.findIdentity;
  var readCert = settings.readInstalledAuthorCert || identityModule.readInstalledAuthorCert;
  var packageDir = settings.packageDir || identityModule.defaultPackageDir();
  var now = settings.now ? settings.now() : Date.now();

  var found = find({ installedAuthorCert: readCert(packageDir) });

  readDevice(function (deviceError, device) {
    var developerMode = !deviceError && String(device && device.developerMode) === "1";
    var developerIp =
      developerMode && Boolean(LOOPBACK_DEVELOPER_IPS[String(device.developerIP || "").trim()]);

    function complete(sdbOk, duid) {
      // An expired identity cannot sign an install the TV accepts.
      var hasIdentity = Boolean(found.identity) && !identityExpired(found.identity, now);
      var deviceIds = hasIdentity ? certificateDeviceIds(found.identity.distributor.chain[0]) : [];
      var deviceOk = null;
      if (hasIdentity && duid && deviceIds.length) deviceOk = deviceIds.indexOf(duid) >= 0;
      var matches = hasIdentity ? found.matchesInstalled : null;
      if (
        hasIdentity &&
        matches === null &&
        settings.refusedAuthorCert &&
        found.identity.author.chain[0].equals(settings.refusedAuthorCert)
      ) {
        matches = false;
      }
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

    // Without the TV's settings page, sdbd answering on 127.0.0.1 still
    // proves both Developer Mode and its Host PC IP.
    if (deviceError) {
      shell("0 getduid", { timeoutMs: SDB_CHECK_TIMEOUT_MS }, function (sdbError, output) {
        var answered = sdbError ? null : parseDuid(output);
        developerMode = developerIp = Boolean(answered);
        complete(answered ? true : null, answered);
      });
      return;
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
  certificateNotAfter: certificateNotAfter,
  checkReadiness: checkReadiness,
  getDeviceInfo: getDeviceInfo,
  parseDuid: parseDuid
};
