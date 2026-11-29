"use strict";

// Creates a signing identity for this TV after the user signs in to their
// Samsung account on a phone. Nuvio shows a QR code of a page this service
// serves on the TV's network address while a sign-in is open. The page links
// to Samsung's sign-in; Samsung then sends the phone to localhost:4794, which
// the phone cannot load, so the user pastes Samsung's answer (the JSON, or
// the address it tried to open) back into the page. The TV then requests its
// certificates and saves the identity where identity.cjs finds it.
//
// Samsung's answer crosses the home network over plain HTTP (the TV has no
// certificate to serve HTTPS with). The page lives at a random 128-bit path
// for at most five minutes and takes one answer.
//
// The sign-in cannot happen in the TV's own browser: opening another app
// freezes Nuvio's services, so nothing would answer Samsung's redirect.
//
// TVs up to Tizen 4.0 also need Samsung's device profile pushed before an
// install; the Plugin Service does not run there, so it is not fetched.

var crypto = require("crypto");
var buffers = require("./buffers.cjs");
var http = require("http");
var os = require("os");
var querystring = require("querystring");
var identity = require("./identity.cjs");
var readiness = require("./readiness.cjs");
var samsungCert = require("./samsung-cert.cjs");
var sdb = require("./sdb.cjs");
var shareFile = require("./share-file.cjs");

var PORT = 2712;
var SESSION_TIMEOUT_MS = 5 * 60 * 1000;
var MAX_ANSWER_BYTES = 16 * 1024;
var PRIVATE_FILE_MODE = 384; // 0600
var SAMSUNG_SIGN_IN_URL =
  "https://account.samsung.com/mobile/account/check.do?serviceID=v285zxnl3h" +
  "&actionID=StartOAuth2&accessToken=Y&redirect_uri=http://localhost:4794/signin/callback";

var DEFAULT_STRINGS = {
  title: "Create a signing certificate",
  stepSignIn: "Sign in to your Samsung account.",
  signIn: "Sign in to Samsung",
  stepPaste:
    "Samsung then opens a page that does not load. Copy what it shows, or its address, and paste it here.",
  paste: "Samsung's answer",
  submit: "Create certificate",
  invalid: "That is not Samsung's answer. Copy the whole text and try again.",
  creating: "Creating the certificate on your TV. You can look at the TV now.",
  closed: "This sign-in has ended. Start again from Nuvio on your TV."
};

function signInError(code) {
  var error = new Error(code);
  error.code = code;
  return error;
}

// "nuvio@example.com" -> "n…@example.com", for the TV screen.
function maskEmail(email) {
  var text = String(email || "");
  var at = text.indexOf("@");
  if (at < 1) return text ? text.charAt(0) + "…" : "";
  return text.charAt(0) + "…" + text.slice(at);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, function (character) {
    return "&#" + character.charCodeAt(0) + ";";
  });
}

// The TV's address for the phone. `preferred` is the one the TV reports for
// its active connection (webapis.network.getIp() in the app); it is used when
// it is one of this device's own addresses, since the first one found may be
// Wi-Fi Direct or a second interface the phone cannot reach.
function lanAddress(preferred) {
  var interfaces = os.networkInterfaces();
  var found = [];
  Object.keys(interfaces).forEach(function (name) {
    (interfaces[name] || []).forEach(function (entry) {
      if (entry.family === "IPv4" && !entry.internal) found.push(entry.address);
    });
  });
  return found.indexOf(preferred) >= 0 ? preferred : found[0] || null;
}

// Set by Nuvio's plugin fetch proxy (plugin-http.cjs) on every plugin
// request: plugins must not answer the sign-in.
var PLUGIN_FETCH_HEADER = "x-nuvio-plugin-fetch";

function page(strings, body) {
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<title>" +
    escapeHtml(strings.title) +
    "</title><style>" +
    "body{margin:0;background:#0d0d0d;color:#fff;font:16px/1.5 system-ui,sans-serif}" +
    "main{max-width:28rem;margin:0 auto;padding:2rem 1.25rem}" +
    "h1{font-size:1.5rem;margin:0 0 1.5rem}" +
    "ol{padding-left:1.25rem;margin:0}li{margin-bottom:1.5rem;color:#b3b3b3}" +
    "a.button,button{display:block;width:100%;box-sizing:border-box;margin-top:.75rem;" +
    "padding:.875rem 1rem;border:0;border-radius:999px;background:#fff;color:#111;" +
    "font:600 1rem system-ui,sans-serif;text-align:center;text-decoration:none}" +
    "textarea{display:block;width:100%;box-sizing:border-box;min-height:7rem;margin-top:.75rem;" +
    "padding:.75rem;border:1px solid #333;border-radius:12px;background:#1a1a1a;color:#fff;" +
    "font:14px/1.4 ui-monospace,monospace}" +
    "p.note{color:#b3b3b3}p.error{color:#cf6679}" +
    "</style></head><body><main><h1>" +
    escapeHtml(strings.title) +
    "</h1>" +
    body +
    "</main></body></html>"
  );
}

function formPage(strings, errorText) {
  return page(
    strings,
    "<ol><li>" +
      escapeHtml(strings.stepSignIn) +
      '<a class="button" href="' +
      escapeHtml(SAMSUNG_SIGN_IN_URL) +
      '" target="_blank" rel="noreferrer">' +
      escapeHtml(strings.signIn) +
      "</a></li><li>" +
      escapeHtml(strings.stepPaste) +
      '<form method="post"><textarea name="answer" aria-label="' +
      escapeHtml(strings.paste) +
      '" required></textarea>' +
      (errorText ? '<p class="error">' + escapeHtml(errorText) + "</p>" : "") +
      "<button>" +
      escapeHtml(strings.submit) +
      "</button></form></li></ol>"
  );
}

function messagePage(strings, text) {
  return page(strings, '<p class="note">' + escapeHtml(text) + "</p>");
}

// Keys Nuvio made with WebCrypto: { author, distributor }, each
// { privateKeyPem, publicKeyDer (base64) }.
function readGivenKeys(keys) {
  function role(value) {
    if (
      !value ||
      typeof value.privateKeyPem !== "string" ||
      typeof value.publicKeyDer !== "string"
    ) {
      return null;
    }
    return {
      privateKeyPem: value.privateKeyPem,
      publicKeyDer: buffers.fromBase64(value.publicKeyDer)
    };
  }
  var author = keys && role(keys.author);
  var distributor = keys && role(keys.distributor);
  return author && distributor ? { author: author, distributor: distributor } : null;
}

// deps (tests only): { createServer, address, readDuid, canGenerateKeys,
// generateKeyPair, requestIdentity, identityPath, setTimeout, clearTimeout,
// randomCode }
function createSignIn(deps) {
  var settings = deps || {};
  var createServer = settings.createServer || http.createServer;
  var address = settings.address || lanAddress;
  var readDuid =
    settings.readDuid ||
    function (callback) {
      sdb.sdbShell("0 getduid", { timeoutMs: 15000 }, function (error, output) {
        callback(error ? null : readiness.parseDuid(output));
      });
    };
  var generateKeyPair = settings.generateKeyPair || samsungCert.generateKeyPair;
  var canGenerateKeys =
    settings.canGenerateKeys ||
    function () {
      return typeof crypto.generateKeyPairSync === "function";
    };
  var requestIdentity = settings.requestIdentity || samsungCert.requestIdentity;
  var identityPath = settings.identityPath || null;
  var schedule = settings.setTimeout || setTimeout;
  var now =
    settings.now ||
    function () {
      return Date.now();
    };
  var unschedule = settings.clearTimeout || clearTimeout;
  var randomCode =
    settings.randomCode ||
    function () {
      return crypto.randomBytes(16).toString("hex");
    };

  var session = null;
  var counter = 0;

  // The TV freezes Nuvio's services while Nuvio is in the background, and
  // the expiry timer with them; the clock decides as well.
  function expireIfDue(current) {
    if (current && current.state === "waiting" && now() >= current.expiresAt) {
      finish(current, "expired");
    }
  }

  function publicState(current) {
    expireIfDue(current);
    if (!current) return { returnValue: true, state: "idle" };
    return {
      returnValue: true,
      sessionId: current.id,
      state: current.state,
      phoneUrl: current.phoneUrl,
      email: current.email ? maskEmail(current.email) : null,
      errorCode: current.errorCode
    };
  }

  function close(current) {
    if (current.timer) unschedule(current.timer);
    current.timer = null;
    if (current.server) {
      try {
        current.server.close();
      } catch (_) {
        // Already closed.
      }
      current.server = null;
    }
    // close() only stops new connections; a phone holding one open must not
    // keep the page alive.
    current.sockets.forEach(function (socket) {
      // end() lets an answer still being written reach the phone first.
      socket.end();
      socket.setTimeout(1000, function () {
        socket.destroy();
      });
    });
    current.sockets = [];
  }

  function finish(current, state, errorCode) {
    current.state = state;
    current.errorCode = errorCode || null;
    current.keys = null;
    close(current);
  }

  // Written into Nuvio's private data folder (identity.cjs) as a new file
  // renamed into place, so a failed write never leaves half an identity.
  // Without that folder the identity is not kept at all.
  function saveIdentity(value) {
    var target = identityPath || identity.nuvioIdentityPath();
    if (!target) throw new Error("Nuvio's private data folder cannot be written");
    shareFile.writeFile(target, JSON.stringify(value), PRIVATE_FILE_MODE);
  }

  function create(current, access) {
    current.state = "creating";
    current.email = access.email;
    readDuid(function (duid) {
      if (current !== session || current.state !== "creating") return;
      if (!duid) {
        finish(current, "failed", "SDB_UNREACHABLE");
        return;
      }
      var keys;
      try {
        keys = current.keys || { author: generateKeyPair(), distributor: generateKeyPair() };
      } catch (error) {
        finish(current, "failed", (error && error.code) || "KEYGEN_UNAVAILABLE");
        return;
      }
      requestIdentity(
        {
          accessToken: access.accessToken,
          userId: access.userId,
          email: access.email,
          duid: duid,
          keys: keys
        },
        function (error, value) {
          if (current !== session || current.state !== "creating") return;
          if (error) {
            finish(current, "failed", error.code || "CERT_REQUEST_FAILED");
            return;
          }
          try {
            saveIdentity(value);
          } catch (_) {
            finish(current, "failed", "CERT_SAVE_FAILED");
            return;
          }
          finish(current, "done");
        }
      );
    });
  }

  function handle(current, request, response) {
    function reply(status, html) {
      response.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        // The page closes with its session; an idle phone connection must
        // not keep the listener open.
        Connection: "close"
      });
      response.end(html);
    }
    expireIfDue(current);
    if (
      request.headers[PLUGIN_FETCH_HEADER] !== undefined ||
      String(request.url).split("?")[0] !== "/nuvio-sign-in/" + current.code
    ) {
      reply(404, "");
      return;
    }
    if (current.state !== "waiting") {
      reply(200, messagePage(current.strings, current.strings.closed));
      return;
    }
    if (request.method !== "POST") {
      reply(200, formPage(current.strings));
      return;
    }
    var chunks = [];
    var received = 0;
    var tooLarge = false;
    request.on("data", function (chunk) {
      received += chunk.length;
      if (received <= MAX_ANSWER_BYTES) {
        chunks.push(chunk);
      } else if (!tooLarge) {
        tooLarge = true;
        reply(413, formPage(current.strings, current.strings.invalid));
        request.destroy();
      }
    });
    request.on("end", function () {
      if (tooLarge) return;
      var form = querystring.parse(Buffer.concat(chunks).toString("utf8"));
      var access = samsungCert.parseAccessInfo(form.answer || form.code);
      if (!access || current.state !== "waiting") {
        reply(400, formPage(current.strings, current.strings.invalid));
        return;
      }
      reply(200, messagePage(current.strings, current.strings.creating));
      create(current, access);
    });
  }

  // payload: { strings, keys, address }. A service runtime that cannot
  // generate keys (Node 4 on Tizen 5.5) answers KEYS_NEEDED before anything
  // opens, so Nuvio makes them with WebCrypto and asks again; the user never
  // signs in for a certificate this TV cannot create. Keys from the caller
  // are only taken then: where the TV makes its own, nobody else knows them.
  function begin(payload, reply) {
    if (session && (session.state === "waiting" || session.state === "creating")) {
      reply(200, publicState(session));
      return;
    }
    var givenKeys = canGenerateKeys() ? null : readGivenKeys(payload && payload.keys);
    if (!givenKeys && !canGenerateKeys()) {
      reply(200, { returnValue: false, errorCode: "KEYS_NEEDED" });
      return;
    }
    var host = address(String((payload && payload.address) || ""));
    if (!host) {
      reply(200, { returnValue: false, errorCode: "NO_NETWORK" });
      return;
    }
    var strings = {};
    Object.keys(DEFAULT_STRINGS).forEach(function (key) {
      var given = payload && payload.strings && payload.strings[key];
      strings[key] = typeof given === "string" && given ? given : DEFAULT_STRINGS[key];
    });
    counter += 1;
    var current = {
      id: "sign-in-" + counter,
      code: randomCode(),
      state: "waiting",
      strings: strings,
      keys: givenKeys,
      email: null,
      errorCode: null,
      expiresAt: now() + SESSION_TIMEOUT_MS,
      sockets: []
    };
    current.phoneUrl = "http://" + host + ":" + PORT + "/nuvio-sign-in/" + current.code;
    current.server = createServer(function (request, response) {
      handle(current, request, response);
    });
    var server = current.server;
    server.on("connection", function (socket) {
      current.sockets.push(socket);
      socket.on("close", function () {
        var index = current.sockets.indexOf(socket);
        if (index >= 0) current.sockets.splice(index, 1);
      });
    });
    server.on("error", function () {
      if (current.state === "waiting") finish(current, "failed", "PORT_BUSY");
    });
    // A session that ended before the listener was up closes it now.
    server.on("listening", function () {
      if (current.server !== server) server.close();
    });
    server.listen(PORT, "0.0.0.0");
    current.timer = schedule(function () {
      if (current.state === "waiting") finish(current, "expired");
    }, SESSION_TIMEOUT_MS);
    session = current;
    reply(200, publicState(current));
  }

  function status(payload, reply) {
    reply(200, publicState(session));
  }

  function cancel(payload, reply) {
    if (session && (session.state === "waiting" || session.state === "creating")) {
      finish(session, "cancelled");
    }
    reply(200, publicState(session));
  }

  return { begin: begin, status: status, cancel: cancel };
}

module.exports = {
  PAGE_STRING_KEYS: Object.keys(DEFAULT_STRINGS),
  PORT: PORT,
  SAMSUNG_SIGN_IN_URL: SAMSUNG_SIGN_IN_URL,
  createSignIn: createSignIn,
  maskEmail: maskEmail
};
