"use strict";

// Creates a Samsung signing identity for this TV, as Tizen Studio's Samsung
// Certificate Extension, NuvioTVSmart-Installer and TizenBrew Installer do
// through tizen.js: two RSA-2048 key pairs, a certificate signing request
// for each, and the author and distributor certificates Samsung's developer
// CA issues for them with the user's Samsung account. The distributor
// certificate lists this TV's DUID.

var crypto = require("crypto");
var fs = require("fs");
var path = require("path");
var urlModule = require("url");
var buffers = require("./buffers.cjs");
var der = require("./der.cjs");

var AUTHOR_URL = "https://svdca.samsungqbe.com/apis/v3/authors";
var DISTRIBUTOR_URL = "https://svdca.samsungqbe.com/apis/v3/distributors";
var REQUEST_TIMEOUT_MS = 60000;
var MAX_ANSWER_BYTES = 256 * 1024;
var OID = {
  commonName: "2.5.4.3",
  emailAddress: "1.2.840.113549.1.9.1",
  extensionRequest: "1.2.840.113549.1.9.14",
  subjectAltName: "2.5.29.17",
  sha512WithRSAEncryption: "1.2.840.113549.1.1.13"
};
// The CAs that issue the author and the (Partner) distributor certificates,
// as NuvioTVSmart-Installer bundles them; they complete each chain.
var CA_FILES = {
  author: "vd_tizen_dev_author_ca.cer",
  distributor: "vd_tizen_dev_partner2.crt"
};

function certError(code, message) {
  var error = new Error(message);
  error.code = code;
  return error;
}

// { privateKeyPem, publicKeyDer } from the runtime. Node 4.4.3 on Tizen 5.5
// cannot generate keys; the app then makes them with WebCrypto.
function generateKeyPair() {
  if (typeof crypto.generateKeyPairSync !== "function") {
    throw certError("KEYGEN_UNAVAILABLE", "This TV cannot generate signing keys");
  }
  var pair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  return { privateKeyPem: pair.privateKey, publicKeyDer: pair.publicKey };
}

function name(attributes) {
  return der.sequence(
    attributes.map(function (attribute) {
      var value =
        attribute[0] === OID.emailAddress
          ? der.ia5String(attribute[1])
          : der.printableString(attribute[1]);
      return der.set([der.sequence([der.objectIdentifier(attribute[0]), value])]);
    })
  );
}

// PKCS#10 request signed with SHA-512, the hash tizen.js uses.
// options: { keys: { privateKeyPem, publicKeyDer }, subject: [[oid, value]], sanUris }
function buildCsr(options) {
  var attributes = [];
  if (options.sanUris && options.sanUris.length) {
    var generalNames = der.sequence(
      options.sanUris.map(function (uri) {
        return der.contextTag(6, buffers.fromString(uri), false);
      })
    );
    attributes.push(
      der.sequence([
        der.objectIdentifier(OID.extensionRequest),
        der.set([
          der.sequence([
            der.sequence([der.objectIdentifier(OID.subjectAltName), der.octetString(generalNames)])
          ])
        ])
      ])
    );
  }
  var info = der.sequence([
    der.integer(0),
    name(options.subject),
    options.keys.publicKeyDer,
    der.contextTag(0, Buffer.concat(attributes), true)
  ]);
  var signature = crypto.createSign("RSA-SHA512").update(info).sign(options.keys.privateKeyPem);
  return der.sequence([
    info,
    der.sequence([der.objectIdentifier(OID.sha512WithRSAEncryption), der.nullValue()]),
    der.bitString(signature)
  ]);
}

function buildAuthorCsr(keys) {
  return buildCsr({ keys: keys, subject: [[OID.commonName, "Nuvio"]], sanUris: [] });
}

function buildDistributorCsr(keys, options) {
  return buildCsr({
    keys: keys,
    subject: [
      [OID.commonName, "TizenSDK"],
      [OID.emailAddress, options.email]
    ],
    sanUris: ["URN:tizen:packageid=", "URN:tizen:deviceid=" + options.duid]
  });
}

function toPem(label, derBytes) {
  var base64 = derBytes
    .toString("base64")
    .replace(/(.{64})/g, "$1\n")
    .replace(/\n$/, "");
  return "-----BEGIN " + label + "-----\n" + base64 + "\n-----END " + label + "-----\n";
}

function firstPemCertificate(text) {
  var match = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(String(text));
  return match ? match[1].replace(/\s+/g, "") : null;
}

function multipart(fields, file) {
  var boundary = "----NuvioForm" + crypto.randomBytes(12).toString("hex");
  var parts = [];
  Object.keys(fields).forEach(function (key) {
    parts.push(
      buffers.fromString(
        "--" +
          boundary +
          '\r\nContent-Disposition: form-data; name="' +
          key +
          '"\r\n\r\n' +
          fields[key] +
          "\r\n"
      )
    );
  });
  parts.push(
    buffers.fromString(
      "--" +
        boundary +
        '\r\nContent-Disposition: form-data; name="' +
        file.field +
        '"; filename="' +
        file.name +
        '"\r\nContent-Type: application/octet-stream\r\n\r\n'
    ),
    file.data,
    buffers.fromString("\r\n--" + boundary + "--\r\n")
  );
  return { boundary: boundary, body: Buffer.concat(parts) };
}

function defaultRequest(url, options, body, callback) {
  var https = require("https");
  var parsed = urlModule.parse(url);
  var settings = {
    hostname: parsed.hostname,
    port: parsed.port || 443,
    path: parsed.path,
    method: "POST",
    headers: options.headers
  };
  try {
    var ca = require("../../plugin-http.cjs").legacyTrustedCa();
    if (ca) settings.ca = ca;
  } catch (_) {
    // Newer runtimes trust current roots without the bundled list.
  }
  var done = false;
  var request = https.request(settings, function (response) {
    if (!done) {
      done = true;
      callback(null, response);
    }
  });
  request.setTimeout(REQUEST_TIMEOUT_MS, function () {
    request.abort();
    if (!done) {
      done = true;
      callback(certError("CERT_REQUEST_FAILED", "Samsung did not answer in time"));
    }
  });
  request.on("error", function (error) {
    if (!done) {
      done = true;
      callback(certError("CERT_REQUEST_FAILED", String(error.message || error)));
    }
  });
  request.end(body);
}

function post(request, url, form, callback) {
  var headers = {
    "Content-Type": "multipart/form-data; boundary=" + form.boundary,
    "Content-Length": String(form.body.length)
  };
  var answered = false;
  function finish(error, leaf) {
    if (answered) return;
    answered = true;
    callback(error, leaf);
  }
  request(url, { headers: headers }, form.body, function (error, response) {
    if (error) {
      finish(error);
      return;
    }
    var chunks = [];
    var received = 0;
    // The request's idle timeout also covers a body that stalls after the
    // headers; it aborts the response, which then never ends.
    var stalled = setTimeout(function () {
      if (typeof response.destroy === "function") response.destroy();
      finish(certError("CERT_REQUEST_FAILED", "Samsung's answer stalled"));
    }, REQUEST_TIMEOUT_MS);
    response.on("data", function (chunk) {
      received += chunk.length;
      if (received <= MAX_ANSWER_BYTES) chunks.push(chunk);
    });
    response.on("error", function (streamError) {
      clearTimeout(stalled);
      finish(certError("CERT_REQUEST_FAILED", String(streamError.message || streamError)));
    });
    response.on("aborted", function () {
      clearTimeout(stalled);
      finish(certError("CERT_REQUEST_FAILED", "The connection to Samsung was lost"));
    });
    response.on("end", function () {
      clearTimeout(stalled);
      var text = Buffer.concat(chunks).toString("utf8");
      var leaf = response.statusCode === 200 ? firstPemCertificate(text) : null;
      if (!leaf) {
        finish(
          certError(
            "CERT_REFUSED",
            "Samsung refused the certificate request (HTTP " +
              response.statusCode +
              "): " +
              text.slice(0, 300)
          )
        );
        return;
      }
      finish(null, leaf);
    });
  });
}

function caChainEntry(role) {
  return firstPemCertificate(fs.readFileSync(path.join(__dirname, "ca", CA_FILES[role]), "utf8"));
}

// options: { accessToken, userId, email, duid,
//   keys: { author, distributor }, request, now }
// Calls back with the identity file object (version 1, see identity.cjs).
function requestIdentity(options, callback) {
  var request = options.request || defaultRequest;
  var account = { access_token: options.accessToken, user_id: options.userId, platform: "VD" };
  var authorForm = multipart(account, {
    field: "csr",
    name: "author.csr",
    data: buffers.fromString(toPem("CERTIFICATE REQUEST", buildAuthorCsr(options.keys.author)))
  });
  post(request, AUTHOR_URL, authorForm, function (authorError, authorLeaf) {
    if (authorError) {
      callback(authorError);
      return;
    }
    var distributorForm = multipart(
      {
        access_token: options.accessToken,
        user_id: options.userId,
        platform: "VD",
        privilege_level: "Partner",
        developer_type: "Individual"
      },
      {
        field: "csr",
        name: "distributor.csr",
        data: buffers.fromString(
          toPem(
            "CERTIFICATE REQUEST",
            buildDistributorCsr(options.keys.distributor, {
              email: options.email,
              duid: options.duid
            })
          )
        )
      }
    );
    post(request, DISTRIBUTOR_URL, distributorForm, function (distributorError, distributorLeaf) {
      if (distributorError) {
        callback(distributorError);
        return;
      }
      callback(null, {
        version: 1,
        duid: options.duid,
        email: options.email,
        author: {
          key: options.keys.author.privateKeyPem,
          chain: [authorLeaf, caChainEntry("author")]
        },
        distributor: {
          key: options.keys.distributor.privateKeyPem,
          chain: [distributorLeaf, caChainEntry("distributor")]
        },
        createdAt: options.now ? options.now() : new Date().toISOString()
      });
    });
  });
}

function fromQuery(text) {
  var query = require("querystring").parse(text);
  if (query.code) {
    try {
      return JSON.parse(query.code);
    } catch (_) {
      return null;
    }
  }
  return query;
}

// Samsung's sign-in hands back JSON (access_token, userId, inputEmailID).
// People paste it, the query string, or the whole callback address.
function parseAccessInfo(text) {
  var value = String(text || "").trim();
  var data = null;
  try {
    data = JSON.parse(value);
  } catch (_) {
    var questionMark = value.indexOf("?");
    data = fromQuery(questionMark >= 0 ? value.slice(questionMark + 1) : value);
  }
  if (!data || typeof data !== "object") return null;
  var accessToken = data.access_token || data.accessToken;
  var userId = data.userId || data.user_id;
  if (!accessToken || !userId) return null;
  return {
    accessToken: String(accessToken),
    userId: String(userId),
    email: String(data.inputEmailID || data.email || userId)
  };
}

module.exports = {
  buildAuthorCsr: buildAuthorCsr,
  buildCsr: buildCsr,
  buildDistributorCsr: buildDistributorCsr,
  generateKeyPair: generateKeyPair,
  parseAccessInfo: parseAccessInfo,
  requestIdentity: requestIdentity
};
