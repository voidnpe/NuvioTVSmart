"use strict";

// Finds a signing identity on the TV that can sign Nuvio updates. Tizen
// installs an update only when its author certificate is the one the
// installed app was signed with, so the identity whose author leaf matches
// the installed author-signature.xml wins; otherwise the first readable one
// is returned for a one-time reinstall.

var fs = require("fs");
var path = require("path");
var buffers = require("./buffers.cjs");
var pkcs12 = require("./pkcs12.cjs");

var DEFAULT_FILES = {
  nuvio: "/home/owner/share/nuvio/tizen-signing-identity.json",
  tizenbrew: "/home/owner/share/tizenbrewInstallerConfig.json"
};
var SOURCE_ORDER = ["nuvio", "tizenbrew"];

// services/tizen/app-update -> the WGT root, where Tizen keeps the
// package's author-signature.xml next to config.xml.
function defaultPackageDir() {
  return path.join(__dirname, "..", "..", "..");
}

function readInstalledAuthorCert(packageDir) {
  var xml;
  try {
    xml = fs.readFileSync(path.join(packageDir, "author-signature.xml"), "utf8");
  } catch (_) {
    return null;
  }
  var match = /<X509Certificate>([\s\S]*?)<\/X509Certificate>/.exec(xml);
  return match ? buffers.fromBase64(match[1].replace(/\s+/g, "")) : null;
}

function readNuvioIdentity(text) {
  var data = JSON.parse(text);
  function role(value) {
    if (!value || typeof value.key !== "string" || !value.chain || !value.chain.length) {
      var error = new Error("The Nuvio signing identity is incomplete");
      error.code = "UNSUPPORTED_IDENTITY_FORMAT";
      throw error;
    }
    return { keyPem: value.key, chain: value.chain.map(buffers.fromBase64) };
  }
  return { author: role(data.author), distributor: role(data.distributor) };
}

function readTizenBrewIdentity(text) {
  var data = JSON.parse(text);
  if (!data.authorCert || !data.distributorCert || !data.password) return null;
  return {
    author: pkcs12.readPkcs12(buffers.fromBase64(data.authorCert), data.password),
    distributor: pkcs12.readPkcs12(buffers.fromBase64(data.distributorCert), data.password)
  };
}

var READERS = { nuvio: readNuvioIdentity, tizenbrew: readTizenBrewIdentity };

// options: { installedAuthorCert: Buffer|null, files: { nuvio, tizenbrew } }
function findIdentity(options) {
  var settings = options || {};
  var files = settings.files || DEFAULT_FILES;
  var installed = settings.installedAuthorCert || null;
  var candidates = [];
  var problems = [];

  SOURCE_ORDER.forEach(function (source) {
    var text;
    try {
      text = fs.readFileSync(files[source], "utf8");
    } catch (_) {
      return;
    }
    try {
      var identity = READERS[source](text);
      if (identity) candidates.push({ source: source, identity: identity });
    } catch (error) {
      problems.push({
        source: source,
        code: (error && error.code) || "UNSUPPORTED_IDENTITY_FORMAT"
      });
    }
  });

  var chosen = null;
  if (installed) {
    chosen = candidates.filter(function (candidate) {
      return candidate.identity.author.chain[0].equals(installed);
    })[0];
  }
  var matches = chosen ? true : installed && candidates.length ? false : null;
  chosen = chosen || candidates[0] || null;
  return {
    source: chosen ? chosen.source : null,
    identity: chosen ? chosen.identity : null,
    matchesInstalled: chosen ? matches : null,
    problems: problems
  };
}

module.exports = {
  DEFAULT_FILES: DEFAULT_FILES,
  defaultPackageDir: defaultPackageDir,
  findIdentity: findIdentity,
  readInstalledAuthorCert: readInstalledAuthorCert
};
