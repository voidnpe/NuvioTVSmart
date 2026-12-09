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

// The page's texts as a script literal: no "</script>", and no U+2028 or
// U+2029, which older JavaScript engines do not accept in a string.
function scriptLiteral(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// options: { identity, version, packageDir, strings, plan }; packageDir is
// Nuvio's WGT root, strings the Updater page's texts in the app's language.
// They are written into the page, so it is in that language even when the
// Updater's service never answers. The plan (see helper/service.cjs) is
// built into the package, where no other app can change it, and its token
// into the page, which the service requires on /retry and /close.
function buildHelperWgt(options) {
  var config = fs
    .readFileSync(path.join(HELPER_DIR, "config.xml"), "utf8")
    .replace("@@VERSION@@", release.normalizeVersion(options.version));
  var page = fs.readFileSync(path.join(HELPER_DIR, "index.html"), "utf8");
  if (options.strings && typeof options.strings === "object") {
    page = page.replace("null; // @@STRINGS@@", scriptLiteral(options.strings) + ";");
  }
  if (options.plan && options.plan.token) {
    page = page.replace('""; // @@TOKEN@@', scriptLiteral(options.plan.token) + ";");
  }
  var files = [
    { name: "config.xml", data: buffers.fromString(config) },
    { name: "index.html", data: buffers.fromString(page) },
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
    { name: "service/buffers.cjs", data: fs.readFileSync(path.join(__dirname, "buffers.cjs")) },
    {
      name: "service/share-file.cjs",
      data: fs.readFileSync(path.join(__dirname, "share-file.cjs"))
    }
  ];
  if (options.plan) {
    files.push({
      name: "service/plan.json",
      data: buffers.fromString(JSON.stringify(options.plan))
    });
  }
  return wgtSign.signWgt(wgtZip.writeZip(files), options.identity);
}

module.exports = {
  HELPER_APP_ID: HELPER_APP_ID,
  HELPER_PACKAGE_ID: HELPER_PACKAGE_ID,
  buildHelperWgt: buildHelperWgt
};
