"use strict";

// Reads the PKCS#12 signing identities that Nuvio TV Installer and TizenBrew
// Installer keep (node-forge defaults: the key in a PBES2 shrouded key bag,
// PBKDF2 with HMAC-SHA1 or SHA-256 and AES-CBC; certificates unencrypted).
// Node 4 has no PKCS#12 API, so the DER is walked here. Other encryptions,
// such as the 3DES and RC2 of older Tizen Studio files, are refused instead
// of guessed at.

var crypto = require("crypto");

var OID_DATA = "1.2.840.113549.1.7.1";
var OID_KEY_BAG = "1.2.840.113549.1.12.10.1.1";
var OID_SHROUDED_KEY_BAG = "1.2.840.113549.1.12.10.1.2";
var OID_CERT_BAG = "1.2.840.113549.1.12.10.1.3";
var OID_X509_CERTIFICATE = "1.2.840.113549.1.9.22.1";
var OID_PBES2 = "1.2.840.113549.1.5.13";
var OID_PBKDF2 = "1.2.840.113549.1.5.12";
var PRF_DIGESTS = {
  "1.2.840.113549.2.7": "sha1",
  "1.2.840.113549.2.9": "sha256"
};
var CIPHERS = {
  "2.16.840.1.101.3.4.1.2": { name: "aes-128-cbc", keyLength: 16 },
  "2.16.840.1.101.3.4.1.22": { name: "aes-192-cbc", keyLength: 24 },
  "2.16.840.1.101.3.4.1.42": { name: "aes-256-cbc", keyLength: 32 }
};

// TizenBrew and openssl write 2048 to 10000 rounds. The count comes from a
// file other apps can write, and the derivation blocks the service, so a
// count far above that is refused rather than run.
var MAX_PBKDF2_ITERATIONS = 200000;
var TAG_INTEGER = 0x02;
var TAG_OCTET_STRING = 0x04;
var TAG_OID = 0x06;
var TAG_SEQUENCE = 0x30;
var TAG_CONTEXT_0 = 0xa0;

function identityError(code, message) {
  var error = new Error(message);
  error.code = code;
  return error;
}

function unsupported(message) {
  return identityError("UNSUPPORTED_IDENTITY_FORMAT", message);
}

function readNode(buffer, offset) {
  if (offset + 2 > buffer.length) throw unsupported("The identity data is truncated");
  var tag = buffer[offset];
  var length = buffer[offset + 1];
  var start = offset + 2;
  if (length & 0x80) {
    var byteCount = length & 0x7f;
    if (byteCount === 0 || byteCount > 4) throw unsupported("Unsupported DER length");
    length = 0;
    for (var i = 0; i < byteCount; i += 1) length = length * 256 + buffer[start + i];
    start += byteCount;
  }
  var end = start + length;
  if (end > buffer.length) throw unsupported("The identity data is truncated");
  return {
    tag: tag,
    end: end,
    value: buffer.slice(start, end),
    der: buffer.slice(offset, end)
  };
}

// Child nodes are read relative to their parent's value, so offsets always
// index the buffer that is passed around.
function childNodes(node) {
  var result = [];
  var offset = 0;
  while (offset < node.value.length) {
    var child = readNode(node.value, offset);
    result.push(child);
    offset = child.end;
  }
  return result;
}

function expect(node, tag, what) {
  if (!node || node.tag !== tag) throw unsupported("Unexpected DER structure at " + what);
  return node;
}

function decodeOid(node) {
  expect(node, TAG_OID, "object identifier");
  var bytes = node.value;
  var parts = [Math.floor(bytes[0] / 40), bytes[0] % 40];
  var value = 0;
  for (var i = 1; i < bytes.length; i += 1) {
    value = value * 128 + (bytes[i] & 0x7f);
    if (!(bytes[i] & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join(".");
}

function decodeInteger(node) {
  expect(node, TAG_INTEGER, "integer");
  var value = 0;
  for (var i = 0; i < node.value.length; i += 1) value = value * 256 + node.value[i];
  return value;
}

function explicitContent(node, what) {
  return childNodes(expect(node, TAG_CONTEXT_0, what))[0];
}

function toPem(der) {
  var base64 = der.toString("base64").replace(/(.{64})/g, "$1\n");
  if (base64.charAt(base64.length - 1) !== "\n") base64 += "\n";
  return "-----BEGIN PRIVATE KEY-----\n" + base64 + "-----END PRIVATE KEY-----\n";
}

function decryptPbes2(algorithm, encrypted, password) {
  var algorithmParts = childNodes(expect(algorithm, TAG_SEQUENCE, "encryption algorithm"));
  if (decodeOid(algorithmParts[0]) !== OID_PBES2) {
    throw unsupported("Only PBES2-encrypted signing keys are supported");
  }
  var schemes = childNodes(expect(algorithmParts[1], TAG_SEQUENCE, "PBES2 parameters"));
  var kdf = childNodes(expect(schemes[0], TAG_SEQUENCE, "key derivation"));
  if (decodeOid(kdf[0]) !== OID_PBKDF2) throw unsupported("Only PBKDF2 is supported");
  var kdfParams = childNodes(expect(kdf[1], TAG_SEQUENCE, "PBKDF2 parameters"));
  var salt = expect(kdfParams[0], TAG_OCTET_STRING, "PBKDF2 salt").value;
  var iterations = decodeInteger(kdfParams[1]);
  if (!(iterations >= 1 && iterations <= MAX_PBKDF2_ITERATIONS)) {
    throw unsupported("The signing key's PBKDF2 round count is out of range");
  }
  var digest = "sha1";
  for (var i = 2; i < kdfParams.length; i += 1) {
    if (kdfParams[i].tag === TAG_SEQUENCE) {
      digest = PRF_DIGESTS[decodeOid(childNodes(kdfParams[i])[0])];
      if (!digest) throw unsupported("Unsupported PBKDF2 PRF");
    }
  }
  var cipherParts = childNodes(expect(schemes[1], TAG_SEQUENCE, "cipher"));
  var cipher = CIPHERS[decodeOid(cipherParts[0])];
  if (!cipher) throw unsupported("Unsupported signing key cipher");
  var iv = expect(cipherParts[1], TAG_OCTET_STRING, "cipher IV").value;
  var key = crypto.pbkdf2Sync(password, salt, iterations, cipher.keyLength, digest);
  try {
    var decipher = crypto.createDecipheriv(cipher.name, key, iv);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]);
  } catch (_) {
    throw identityError("BAD_PASSWORD", "The signing identity password is wrong");
  }
}

function readSafeBags(safeContents, password, identity) {
  childNodes(expect(safeContents, TAG_SEQUENCE, "safe contents")).forEach(function (bag) {
    var parts = childNodes(expect(bag, TAG_SEQUENCE, "safe bag"));
    var bagId = decodeOid(parts[0]);
    var bagValue = explicitContent(parts[1], "safe bag value");
    if (bagId === OID_SHROUDED_KEY_BAG) {
      var encryptedInfo = childNodes(expect(bagValue, TAG_SEQUENCE, "encrypted key"));
      var keyDer = decryptPbes2(
        encryptedInfo[0],
        expect(encryptedInfo[1], TAG_OCTET_STRING, "encrypted key data").value,
        password
      );
      // A wrong password that still unpads cleanly yields garbage, not a key.
      if (keyDer[0] !== TAG_SEQUENCE) {
        throw identityError("BAD_PASSWORD", "The signing identity password is wrong");
      }
      identity.keyDer = keyDer;
    } else if (bagId === OID_KEY_BAG) {
      identity.keyDer = expect(bagValue, TAG_SEQUENCE, "key").der;
    } else if (bagId === OID_CERT_BAG) {
      var certParts = childNodes(expect(bagValue, TAG_SEQUENCE, "certificate bag"));
      if (decodeOid(certParts[0]) === OID_X509_CERTIFICATE) {
        identity.chain.push(explicitContent(certParts[1], "certificate value").value);
      }
    }
  });
}

function readPkcs12(der, password) {
  var identity = { keyDer: null, chain: [] };
  var pfx = childNodes(expect(readNode(der, 0), TAG_SEQUENCE, "PFX"));
  var authSafe = childNodes(expect(pfx[1], TAG_SEQUENCE, "authenticated safe"));
  if (decodeOid(authSafe[0]) !== OID_DATA)
    throw unsupported("Signed PKCS#12 files are not supported");
  var safeList = readNode(
    expect(explicitContent(authSafe[1], "authenticated safe content"), TAG_OCTET_STRING, "data")
      .value,
    0
  );
  childNodes(expect(safeList, TAG_SEQUENCE, "content list")).forEach(function (contentInfo) {
    var parts = childNodes(expect(contentInfo, TAG_SEQUENCE, "content info"));
    if (decodeOid(parts[0]) !== OID_DATA) {
      throw unsupported("Encrypted certificate bags are not supported");
    }
    var data = expect(explicitContent(parts[1], "content"), TAG_OCTET_STRING, "data").value;
    readSafeBags(readNode(data, 0), String(password || ""), identity);
  });
  if (!identity.keyDer) throw unsupported("The signing identity has no private key");
  if (!identity.chain.length) throw unsupported("The signing identity has no certificate");
  return { keyPem: toPem(identity.keyDer), chain: identity.chain };
}

module.exports = { readPkcs12: readPkcs12 };
