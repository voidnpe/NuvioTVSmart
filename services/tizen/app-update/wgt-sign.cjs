"use strict";

// Signs a WGT for this TV the way NuvioTVSmart-Installer does
// (src/vendor/tizen-js/src/packageSigner.js): an author signature over every
// file, then a distributor signature over author-signature.xml and every
// file, both XML-DSig with SHA-512 digests and RSA-SHA512. The XML is built
// as fixed text, so the canonical SignedInfo is that text with the XML-DSig
// namespace on its root; scripts/test-tizen-app-update-sign.mjs pins the
// output to the installer's byte for byte.

var crypto = require("crypto");
var buffers = require("./buffers.cjs");
var wgtZip = require("./wgt-zip.cjs");

var AUTHOR_SIGNATURE = "author-signature.xml";
var DISTRIBUTOR_SIGNATURE = "signature1.xml";
var XMLDSIG_NAMESPACE = "http://www.w3.org/2000/09/xmldsig#";
// Digests of the fixed <Object Id="prop"> blocks below, as Samsung's tools
// write them.
var PROP_DIGESTS = {
  AuthorSignature:
    "aXbSAVgmAz0GsBUeZ1UmNDRrxkWhDUVGb45dZcNRq429wX3X+x6kaXT3NdNDTSNVTU+ypkysPMGvQY10fG1EWQ==",
  DistributorSignature:
    "/r5npk2VVA46QFJnejgONBEh4BWtjrtu9x/IFeLksjWyGmB/cMWKSJWQl7aU3YRQRZ3AesG8gF7qGyvKX9Snig=="
};

function isSignatureFile(name) {
  return name === AUTHOR_SIGNATURE || /^signature\d+\.xml$/.test(name);
}

function wrap76(text) {
  return text.replace(/(.{76})/g, "$1\n");
}

function reference(uri, digestBase64) {
  var transforms =
    uri === "#prop"
      ? "<Transforms>\n" +
        '<Transform Algorithm="http://www.w3.org/2006/12/xml-c14n11"></Transform>\n' +
        "</Transforms>\n"
      : "";
  return (
    '<Reference URI="' +
    uri +
    '">\n' +
    transforms +
    '<DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha512"></DigestMethod>\n' +
    "<DigestValue>" +
    wrap76(digestBase64) +
    "</DigestValue>\n" +
    "</Reference>\n"
  );
}

function signatureXml(id, files, signer) {
  var references = files
    .map(function (file) {
      var digest = crypto.createHash("sha512").update(file.data).digest("base64");
      return reference(encodeURIComponent(file.name), digest);
    })
    .join("");
  references += reference("#prop", PROP_DIGESTS[id]);

  var signedInfo =
    "<SignedInfo>\n" +
    '<CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></CanonicalizationMethod>\n' +
    '<SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha512"></SignatureMethod>\n' +
    references +
    "</SignedInfo>";
  var canonical = signedInfo.replace(
    "<SignedInfo>",
    '<SignedInfo xmlns="' + XMLDSIG_NAMESPACE + '">'
  );
  var signatureValue = crypto
    .createSign("RSA-SHA512")
    .update(canonical)
    .sign(signer.keyPem, "base64");

  var keyInfo = "<KeyInfo>\n<X509Data>";
  signer.chain.forEach(function (der) {
    keyInfo += "\n<X509Certificate>\n" + wrap76(der.toString("base64")) + "\n</X509Certificate>";
  });
  keyInfo += "\n</X509Data>\n</KeyInfo>\n";

  var role = id === "AuthorSignature" ? "author" : "distributor";
  return (
    '<Signature xmlns="' +
    XMLDSIG_NAMESPACE +
    '" Id="' +
    id +
    '">\n' +
    signedInfo +
    "\n<SignatureValue>\n" +
    wrap76(signatureValue) +
    "\n</SignatureValue>\n" +
    keyInfo +
    '<Object Id="prop">' +
    '<SignatureProperties xmlns:dsp="http://www.w3.org/2009/xmldsig-properties">' +
    '<SignatureProperty Id="profile" Target="#' +
    id +
    '">' +
    '<dsp:Profile URI="http://www.w3.org/ns/widgets-digsig#profile"></dsp:Profile>' +
    "</SignatureProperty>" +
    '<SignatureProperty Id="role" Target="#' +
    id +
    '">' +
    '<dsp:Role URI="http://www.w3.org/ns/widgets-digsig#role-' +
    role +
    '"></dsp:Role>' +
    "</SignatureProperty>" +
    '<SignatureProperty Id="identifier" Target="#' +
    id +
    '">' +
    "<dsp:Identifier></dsp:Identifier></SignatureProperty></SignatureProperties></Object>\n" +
    "</Signature>\n"
  );
}

// identity: { author: { keyPem, chain }, distributor: { keyPem, chain } }
function signWgt(zipBuffer, identity) {
  var kept = wgtZip.readZip(zipBuffer).filter(function (entry) {
    return !isSignatureFile(entry.name);
  });
  var files = kept
    .filter(function (entry) {
      return !entry.directory;
    })
    .map(function (entry) {
      return { name: entry.name, data: wgtZip.inflateEntry(entry) };
    });
  var author = buffers.fromString(signatureXml("AuthorSignature", files, identity.author));
  var distributor = buffers.fromString(
    signatureXml(
      "DistributorSignature",
      [{ name: AUTHOR_SIGNATURE, data: author }].concat(files),
      identity.distributor
    )
  );
  return wgtZip.writeZip(
    [
      { name: DISTRIBUTOR_SIGNATURE, data: distributor },
      { name: AUTHOR_SIGNATURE, data: author }
    ].concat(kept)
  );
}

module.exports = { signWgt: signWgt };
