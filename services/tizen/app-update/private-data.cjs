"use strict";

// Nuvio's private data folder, which no other package can open (they get
// EACCES), which an update keeps and an uninstall wipes. The service writes
// it; the page reads the same folder as tizen.filesystem's "wgt-private"
// root. Tizen 7 and later reach it through /home/owner; older TVs keep it
// under /opt/usr/home/owner, so both are tried.

var crypto = require("crypto");
var fs = require("fs");
var path = require("path");
var shareFile = require("./share-file.cjs");

var DATA_ROOTS = ["/home/owner/apps_rw", "/opt/usr/home/owner/apps_rw"];
// Read by the page, tizenAppUpdate.js SERVICE_TOKEN_FILE.
var SERVICE_TOKEN_FILE = "app-update-token";
var PRIVATE_FILE_MODE = 384; // 0600

// services/tizen/app-update -> the WGT root, where config.xml names the
// package.
function defaultPackageDir() {
  return path.join(__dirname, "..", "..", "..");
}

function packageIdOf(packageDir) {
  var config = fs.readFileSync(path.join(packageDir, "config.xml"), "utf8");
  var match = /<tizen:application\b[^>]*\spackage="([A-Za-z0-9]{10})"/.exec(config);
  return match ? match[1] : null;
}

// The first data folder the service can write, or null.
// options (tests only): { packageDir, roots }
function findDataDir(options) {
  var settings = options || {};
  var packageId;
  try {
    packageId = packageIdOf(settings.packageDir || defaultPackageDir());
  } catch (_) {
    return null;
  }
  if (!packageId) return null;
  var roots = settings.roots || DATA_ROOTS;
  for (var i = 0; i < roots.length; i += 1) {
    var dir = roots[i] + "/" + packageId + "/data";
    try {
      if (fs.statSync(dir).isDirectory()) {
        fs.accessSync(dir, fs.W_OK);
        return dir;
      }
    } catch (_) {
      // Not this TV's layout.
    }
  }
  return null;
}

function noDataDir() {
  var error = new Error("Nuvio's private data folder cannot be written");
  error.code = "NO_PRIVATE_DATA";
  return error;
}

// A new secret for /app-update, written where only Nuvio's page can read
// it. Called at each start of the Plugin Service, so a secret read before
// a restart stops working.
// options (tests only): { packageDir, roots }
function createServiceToken(options) {
  var dir = findDataDir(options);
  if (!dir) throw noDataDir();
  var token = crypto.randomBytes(16).toString("hex");
  shareFile.writeFile(path.join(dir, SERVICE_TOKEN_FILE), token, PRIVATE_FILE_MODE);
  return token;
}

module.exports = {
  SERVICE_TOKEN_FILE: SERVICE_TOKEN_FILE,
  createServiceToken: createServiceToken,
  findDataDir: findDataDir
};
