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
var privateData = require("./private-data.cjs");
var shareFile = require("./share-file.cjs");

// The identity Nuvio makes (sign-in.cjs) lives in Nuvio's private data
// folder: in the share folder any app on the TV could take the key and
// sign a Nuvio of its own that the TV installs as an update, keeping every
// account. Earlier versions kept it there; it is moved once. TizenBrew's
// own file stays where TizenBrew keeps it.
var NUVIO_FILE_NAME = "tizen-signing-identity.json";
var SHARED_NUVIO_FILE = "/home/owner/share/nuvio/" + NUVIO_FILE_NAME;
var TIZENBREW_FILE = "/home/owner/share/tizenbrewInstallerConfig.json";
var SOURCE_ORDER = ["nuvio", "tizenbrew"];
var PRIVATE_FILE_MODE = 384; // 0600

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

// Where Nuvio keeps the identity it makes, or null when its private folder
// cannot be written. options (tests only): see privateData.findDataDir.
function nuvioIdentityPath(options) {
  var dir = privateData.findDataDir(options);
  return dir ? path.join(dir, NUVIO_FILE_NAME) : null;
}

// Moves an identity from the share folder into the private one. The share
// copy goes only once the private one exists, so a TV whose private folder
// cannot be written keeps it.
function moveSharedIdentity(privatePath, sharedPath) {
  var text;
  try {
    text = fs.readFileSync(sharedPath, "utf8");
  } catch (_) {
    return;
  }
  if (!privatePath) return;
  try {
    fs.statSync(privatePath);
  } catch (_) {
    try {
      shareFile.writeFile(privatePath, text, PRIVATE_FILE_MODE);
    } catch (_) {
      return;
    }
  }
  shareFile.removeFile(sharedPath);
}

// The files findIdentity reads, after moving an older share copy.
// options (tests only): { packageDir, roots, sharedFile, tizenbrewFile }
function defaultFiles(options) {
  var settings = options || {};
  var nuvio = nuvioIdentityPath(settings);
  moveSharedIdentity(nuvio, settings.sharedFile || SHARED_NUVIO_FILE);
  return { nuvio: nuvio, tizenbrew: settings.tizenbrewFile || TIZENBREW_FILE };
}

// options: { installedAuthorCert: Buffer|null, files: { nuvio, tizenbrew } }
function findIdentity(options) {
  var settings = options || {};
  var files = settings.files || defaultFiles();
  var installed = settings.installedAuthorCert || null;
  var candidates = [];
  var problems = [];

  SOURCE_ORDER.forEach(function (source) {
    var text;
    if (!files[source]) return;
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
  defaultFiles: defaultFiles,
  defaultPackageDir: defaultPackageDir,
  findIdentity: findIdentity,
  nuvioIdentityPath: nuvioIdentityPath,
  readInstalledAuthorCert: readInstalledAuthorCert
};
