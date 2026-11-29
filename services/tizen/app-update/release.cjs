"use strict";

// Finds and downloads the Tizen WGT of the release this package names.
// The repository, the hosts a download may be redirected to and the asset
// name are fixed here and never come from a caller: the signing identity on
// the TV must only ever sign Nuvio's own release.

var crypto = require("crypto");
var fs = require("fs");
var https = require("https");
var urlModule = require("url");
var shareFile = require("./share-file.cjs");
var wgtZip = require("./wgt-zip.cjs");

// Names GitHub allows, and never "." or "..", which would change the path.
var OWNER_PATTERN = /^[A-Za-z0-9-]{1,39}$/;
var REPO_PATTERN = /^(?!\.+$)[A-Za-z0-9._-]{1,100}$/;

// The repository comes from GITHUB_OWNER/GITHUB_REPO in local.properties,
// written into update-source.json when the package is built; the copy in
// the source tree names upstream.
var REPOSITORY = readRepository();
var RELEASE_API_URL = "https://api.github.com/repos/" + REPOSITORY + "/releases/tags/";
var DOWNLOAD_URL = "https://github.com/" + REPOSITORY + "/releases/download/";
// null without a valid update-source.json: falling back to upstream would
// install its release over a fork's build, so nothing is updated then.
function readRepository() {
  var source = null;
  try {
    source = JSON.parse(fs.readFileSync(__dirname + "/update-source.json", "utf8"));
  } catch (_) {
    source = null;
  }
  var valid =
    source && OWNER_PATTERN.test(String(source.owner)) && REPO_PATTERN.test(String(source.repo));
  return valid ? source.owner + "/" + source.repo : null;
}
// Three numeric parts at most, as config.xml holds: a fourth would be cut
// off, and the same version offered again forever.
var TAG_PATTERN = /^v?\d+(\.\d+){0,2}$/;
var ALLOWED_HOSTS = {
  "api.github.com": true,
  "github.com": true,
  "objects.githubusercontent.com": true,
  "release-assets.githubusercontent.com": true
};
var ASSET_PATTERN = /^NuvioTV-Tizen-.+\.wgt$/;
var MAX_REDIRECTS = 5;
var MAX_RELEASE_BYTES = 1024 * 1024;
// A Nuvio package is about 9 MB. Whatever a release says, nothing larger is
// downloaded, read or signed.
var MAX_DOWNLOAD_BYTES = 150 * 1024 * 1024;
var REQUEST_TIMEOUT_MS = 30000;
var DOWNLOAD_ATTEMPTS = 2;

function releaseError(code, message) {
  var error = new Error(message);
  error.code = code;
  return error;
}

function legacyTrustedCa() {
  try {
    return require("../../plugin-http.cjs").legacyTrustedCa();
  } catch (_) {
    return null;
  }
}

// WHATWG URL where the runtime has it (url.parse is deprecated there), and
// url.parse on Node 4.4.3, which has no URL class.
function parseUrl(value) {
  if (typeof urlModule.URL === "function") {
    var parsed = new urlModule.URL(value);
    return {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search
    };
  }
  return urlModule.parse(value);
}

function resolveUrl(base, location) {
  return typeof urlModule.URL === "function"
    ? new urlModule.URL(location, base).toString()
    : urlModule.resolve(base, location);
}

function defaultRequest(url, headers, callback) {
  var parsed = parseUrl(url);
  var done = false;
  function finish(error, response) {
    if (done) return;
    done = true;
    callback(error, response);
  }
  var options = {
    hostname: parsed.hostname,
    port: parsed.port || 443,
    path: parsed.path,
    method: "GET",
    headers: headers
  };
  var ca = legacyTrustedCa();
  if (ca) options.ca = ca;
  var request = https.request(options, function (response) {
    finish(null, response);
  });
  request.setTimeout(REQUEST_TIMEOUT_MS, function () {
    request.abort();
    finish(releaseError("DOWNLOAD_FAILED", "GitHub did not answer in time"));
  });
  request.on("error", function (error) {
    finish(error);
  });
  request.end();
}

// Follows redirects, but only within ALLOWED_HOSTS and only over HTTPS.
function get(url, request, redirectsLeft, callback) {
  var parsed;
  try {
    parsed = parseUrl(url);
  } catch (_) {
    callback(releaseError("REDIRECT_BLOCKED", "Refusing to download from an invalid address"));
    return;
  }
  if (parsed.protocol !== "https:" || !ALLOWED_HOSTS[String(parsed.hostname).toLowerCase()]) {
    callback(releaseError("REDIRECT_BLOCKED", "Refusing to download from " + parsed.hostname));
    return;
  }
  var headers = { "User-Agent": "Nuvio-TV-Tizen", Accept: "application/vnd.github+json" };
  request(url, headers, function (error, response) {
    if (error) {
      callback(error);
      return;
    }
    var status = response.statusCode;
    if (status >= 300 && status < 400 && response.headers.location) {
      response.resume();
      if (redirectsLeft <= 0) {
        callback(releaseError("DOWNLOAD_FAILED", "Too many redirects"));
        return;
      }
      get(resolveUrl(url, response.headers.location), request, redirectsLeft - 1, callback);
      return;
    }
    callback(null, response);
  });
}

function versionParts(value) {
  var parts = String(value || "")
    .trim()
    .replace(/^v/i, "")
    .split(/[.\-_]/)
    .map(function (part) {
      var match = /^\d+/.exec(part);
      return match ? parseInt(match[0], 10) : NaN;
    })
    .filter(function (part) {
      return !isNaN(part);
    });
  return parts.length ? parts : null;
}

function compareVersions(left, right) {
  var a = versionParts(left) || [];
  var b = versionParts(right) || [];
  for (var i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0) ? 1 : -1;
  }
  return 0;
}

// Same rule as scripts/package-tizen.mjs normalizeVersion(): config.xml holds
// three numeric parts.
function normalizeVersion(value) {
  var parts = String(value || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map(function (part) {
      return String(parseInt(part, 10) || 0);
    });
  while (parts.length < 3) parts.push("0");
  return parts.slice(0, 3).join(".");
}

function releaseAsset(release, options) {
  if (!release || release.draft || release.prerelease) return null;
  if (normalizeVersion(release.tag_name) !== normalizeVersion(options.tag)) return null;
  var asset = (release.assets || []).filter(function (item) {
    return ASSET_PATTERN.test(String(item && item.name));
  })[0];
  if (!asset) {
    throw releaseError("NO_TIZEN_ASSET", "Release " + release.tag_name + " has no Tizen package");
  }
  var digest = /^sha256:([0-9a-f]{64})$/i.exec(String(asset.digest || ""));
  return {
    name: asset.name,
    url: asset.browser_download_url,
    size: Number(asset.size) || null,
    sha256: digest ? digest[1].toLowerCase() : null
  };
}

// The release's own download address, used when the GitHub API cannot be
// asked (60 unauthenticated requests per hour, shared by the household).
// Releases are not signed by their author, so what the download is checked
// against comes from GitHub's release listing: here the size and, when it
// has one, the digest that the app read from that listing for the update
// it offers (`known`). Without at least the size the download is refused
// rather than taken on trust.
function directAsset(tag, known) {
  var size = Number(known && known.size) || 0;
  if (!(size > 0)) return null;
  var name = "NuvioTV-Tizen-" + tag + ".wgt";
  var digest = String((known && known.sha256) || "").toLowerCase();
  return {
    name: name,
    url: DOWNLOAD_URL + encodeURIComponent(tag) + "/" + encodeURIComponent(name),
    size: size,
    sha256: /^[0-9a-f]{64}$/.test(digest) ? digest : null
  };
}

function readJson(response, callback) {
  var chunks = [];
  var received = 0;
  var failed = false;
  response.on("data", function (chunk) {
    received += chunk.length;
    if (received > MAX_RELEASE_BYTES && !failed) {
      failed = true;
      if (typeof response.destroy === "function") response.destroy();
      callback(releaseError("RELEASE_CHECK_FAILED", "The release description is too large"));
      return;
    }
    chunks.push(chunk);
  });
  response.on("error", function (streamError) {
    if (failed) return;
    failed = true;
    callback(releaseError("RELEASE_CHECK_FAILED", String(streamError.message || streamError)));
  });
  response.on("end", function () {
    if (failed) return;
    try {
      callback(null, JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch (_) {
      callback(releaseError("RELEASE_CHECK_FAILED", "GitHub sent an unreadable release"));
    }
  });
}

// options: { tag, currentVersion, request, known: { size, sha256 } }; known
// is what the app's own release listing said about the Tizen package, used
// only when the API cannot be asked here. Calls back with
// { tag, version, asset, verifiedDigest }.
function resolveRelease(options, callback) {
  var tag = String(options.tag || "").trim();
  if (!REPOSITORY) {
    callback(releaseError("NO_UPDATE_SOURCE", "This package does not name its release source"));
    return;
  }
  if (!TAG_PATTERN.test(tag)) {
    callback(releaseError("NO_RELEASE", "Not a Nuvio release tag"));
    return;
  }
  if (compareVersions(tag, options.currentVersion) <= 0) {
    callback(releaseError("NOT_NEWER", "Release " + tag + " is not newer than this app"));
    return;
  }
  var request = options.request || defaultRequest;
  function result(asset) {
    return {
      tag: tag,
      version: normalizeVersion(tag),
      asset: asset,
      verifiedDigest: Boolean(asset.sha256)
    };
  }
  function fallback() {
    var asset = directAsset(tag, options.known);
    if (asset) callback(null, result(asset));
    else callback(releaseError("RELEASE_UNVERIFIED", "GitHub did not describe release " + tag));
  }
  get(
    RELEASE_API_URL + encodeURIComponent(tag),
    request,
    MAX_REDIRECTS,
    function (error, response) {
      if (error) {
        fallback();
        return;
      }
      if (response.statusCode === 404) {
        response.resume();
        callback(releaseError("NO_RELEASE", "GitHub has no release " + tag));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        fallback();
        return;
      }
      readJson(response, function (jsonError, release) {
        if (jsonError) {
          fallback();
          return;
        }
        var asset;
        try {
          asset = releaseAsset(release, { tag: tag });
        } catch (assetError) {
          callback(assetError);
          return;
        }
        if (!asset) {
          callback(
            releaseError("NO_RELEASE", "Release " + tag + " is not a published stable release")
          );
          return;
        }
        callback(null, result(asset));
      });
    }
  );
}

function removeQuietly(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (_) {
    // Nothing to remove.
  }
}

// options: { request, onProgress(received, total), signal: { aborted, onabort } }.
// The file is written to destPath + ".part" and renamed only once it is
// complete and matches the asset size and digest. A cancelled download stops
// at once, also when the cancel came before GitHub answered.
function downloadAsset(asset, destPath, options, callback) {
  var settings = options || {};
  var request = settings.request || defaultRequest;
  var signal = settings.signal || {};
  var partPath = destPath + ".part";
  var done = false;

  function finish(error) {
    if (done) return;
    done = true;
    signal.onabort = null;
    if (error) {
      removeQuietly(partPath);
      removeQuietly(destPath);
    }
    callback(error || null);
  }

  function attempt(number) {
    if (signal.aborted) {
      finish(releaseError("CANCELLED", "The download was cancelled"));
      return;
    }
    function retryOrFail(error) {
      if (done) return;
      if (signal.aborted) {
        finish(releaseError("CANCELLED", "The download was cancelled"));
      } else if (number < DOWNLOAD_ATTEMPTS && !(error && error.final)) {
        removeQuietly(partPath);
        attempt(number + 1);
      } else {
        finish(
          error && error.code && error.final
            ? error
            : releaseError("DOWNLOAD_FAILED", String((error && error.message) || error))
        );
      }
    }

    if (!(asset.size > 0) || asset.size > MAX_DOWNLOAD_BYTES) {
      var sizeError = releaseError("DOWNLOAD_FAILED", "The release does not have a usable size");
      sizeError.final = true;
      finish(sizeError);
      return;
    }
    get(asset.url, request, MAX_REDIRECTS, function (error, response) {
      if (done) {
        if (response && typeof response.destroy === "function") response.destroy();
        return;
      }
      if (signal.aborted) {
        if (response && typeof response.destroy === "function") response.destroy();
        finish(releaseError("CANCELLED", "The download was cancelled"));
        return;
      }
      if (error) {
        if (error.code === "REDIRECT_BLOCKED") finish(error);
        else retryOrFail(error);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        var httpError = releaseError(
          "DOWNLOAD_FAILED",
          "GitHub answered HTTP " + response.statusCode
        );
        httpError.final = response.statusCode < 500;
        retryOrFail(httpError);
        return;
      }
      var total = asset.size;
      var hash = crypto.createHash("sha256");
      var received = 0;
      var ended = false;
      var failed = false;
      var file;
      removeQuietly(partPath);
      try {
        file = fs.createWriteStream(partPath, { fd: shareFile.openNew(partPath) });
      } catch (openError) {
        if (typeof response.destroy === "function") response.destroy();
        var openFailure = releaseError(
          openError && openError.code === "ENOSPC" ? "NO_SPACE" : "DOWNLOAD_FAILED",
          String((openError && openError.message) || openError)
        );
        openFailure.final = true;
        retryOrFail(openFailure);
        return;
      }

      function fail(failure) {
        if (failed) return;
        failed = true;
        if (typeof response.destroy === "function") response.destroy();
        file.on("close", function () {
          retryOrFail(failure);
        });
        file.end();
      }

      signal.onabort = function () {
        fail(releaseError("CANCELLED", "The download was cancelled"));
      };
      file.on("error", function (fileError) {
        var noSpace = fileError && fileError.code === "ENOSPC";
        var failure = releaseError(
          noSpace ? "NO_SPACE" : "DOWNLOAD_FAILED",
          noSpace ? "Not enough free space on the TV" : String(fileError.message)
        );
        failure.final = true;
        failed = true;
        retryOrFail(failure);
      });
      response.on("data", function (chunk) {
        if (failed) return;
        received += chunk.length;
        if (received > asset.size) {
          var tooLarge = releaseError("DOWNLOAD_FAILED", "The download is larger than the release");
          tooLarge.final = true;
          fail(tooLarge);
          return;
        }
        hash.update(chunk);
        file.write(chunk);
        if (typeof settings.onProgress === "function") settings.onProgress(received, total);
      });
      response.on("error", function (streamError) {
        fail(streamError);
      });
      response.on("aborted", function () {
        fail(releaseError("DOWNLOAD_FAILED", "The connection to GitHub was lost"));
      });
      response.on("end", function () {
        if (failed) return;
        ended = true;
        file.end();
      });
      file.on("finish", function () {
        if (failed || !ended) return;
        if (received !== asset.size) {
          fail(releaseError("DOWNLOAD_FAILED", "The download is incomplete"));
          return;
        }
        if (asset.sha256 && hash.digest("hex") !== asset.sha256) {
          var mismatch = releaseError("DIGEST_MISMATCH", "The download does not match the release");
          mismatch.final = true;
          failed = true;
          retryOrFail(mismatch);
          return;
        }
        try {
          fs.renameSync(partPath, destPath);
        } catch (renameError) {
          finish(releaseError("DOWNLOAD_FAILED", String(renameError.message)));
          return;
        }
        finish(null);
      });
    });
  }

  attempt(1);
}

function attribute(xml, elementPattern, name) {
  var element = elementPattern.exec(xml);
  if (!element) return null;
  var match = new RegExp("\\s" + name + '="([^"]*)"').exec(element[0]);
  return match ? match[1] : null;
}

function verifyWgt(zipBuffer, options) {
  var config;
  try {
    var entry = wgtZip.readZip(zipBuffer).filter(function (item) {
      return item.name === "config.xml";
    })[0];
    if (!entry) return { ok: false, code: "DAMAGED_PACKAGE" };
    // A comment could hold a second, decoy element for the patterns below.
    config = wgtZip
      .inflateEntry(entry)
      .toString("utf8")
      .replace(/<!--[\s\S]*?-->/g, "");
  } catch (_) {
    return { ok: false, code: "DAMAGED_PACKAGE" };
  }
  if (attribute(config, /<tizen:application\b[^>]*>/, "package") !== options.packageId) {
    return { ok: false, code: "WRONG_PACKAGE" };
  }
  if (attribute(config, /<widget\b[^>]*>/, "version") !== normalizeVersion(options.tag)) {
    return { ok: false, code: "WRONG_VERSION" };
  }
  var hasServices = [".EngineFsService", ".PluginService"].every(function (suffix) {
    return config.indexOf('<tizen:service id="' + options.packageId + suffix + '"') >= 0;
  });
  if (!hasServices) return { ok: false, code: "MISSING_SERVICES" };
  return { ok: true, code: null };
}

module.exports = {
  MAX_DOWNLOAD_BYTES: MAX_DOWNLOAD_BYTES,
  compareVersions: compareVersions,
  downloadAsset: downloadAsset,
  normalizeVersion: normalizeVersion,
  resolveRelease: resolveRelease,
  verifyWgt: verifyWgt
};
