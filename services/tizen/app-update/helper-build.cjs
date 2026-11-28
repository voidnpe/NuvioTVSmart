"use strict";

// Builds the Nuvio Updater package (see helper/service.js) on the TV and
// signs it with the identity that signs the Nuvio update. The files come
// from this package's own folder and from Nuvio's installed assets, so the
// Updater always matches the Nuvio that starts it.

var fs = require("fs");
var path = require("path");
var buffers = require("./buffers.cjs");
var release = require("./release.cjs");
var wgtSign = require("./wgt-sign.cjs");
var wgtZip = require("./wgt-zip.cjs");

var HELPER_PACKAGE_ID = "NuvioUpdtr";
var HELPER_APP_ID = "NuvioUpdtr.Updater";
var HELPER_DIR = path.join(__dirname, "helper");

// options: { identity, version, packageDir }; packageDir is Nuvio's WGT root.
function buildHelperWgt(options) {
  var config = fs
    .readFileSync(path.join(HELPER_DIR, "config.xml"), "utf8")
    .replace("@@VERSION@@", release.normalizeVersion(options.version));
  var files = [
    { name: "config.xml", data: buffers.fromString(config) },
    { name: "index.html", data: fs.readFileSync(path.join(HELPER_DIR, "index.html")) },
    {
      name: "icon.png",
      data: fs.readFileSync(path.join(options.packageDir, "assets", "images", "tizenIcon.png"))
    },
    {
      name: "wordmark.png",
      data: fs.readFileSync(
        path.join(options.packageDir, "assets", "brand", "app_logo_wordmark.png")
      )
    },
    { name: "service/service.js", data: fs.readFileSync(path.join(HELPER_DIR, "service.cjs")) },
    { name: "service/sdb.cjs", data: fs.readFileSync(path.join(__dirname, "sdb.cjs")) },
    { name: "service/buffers.cjs", data: fs.readFileSync(path.join(__dirname, "buffers.cjs")) }
  ];
  return wgtSign.signWgt(wgtZip.writeZip(files), options.identity);
}

module.exports = {
  HELPER_APP_ID: HELPER_APP_ID,
  HELPER_PACKAGE_ID: HELPER_PACKAGE_ID,
  buildHelperWgt: buildHelperWgt
};
