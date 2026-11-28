import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// signer/author-signature.xml and signer/signature1.xml were written by
// NuvioTVSmart-Installer's src/vendor/tizen-js/src/packageSigner.js for
// signer/unsigned-widget.bin with the throw-away identities in this folder, so these
// tests pin the TV-side signer to the output the installer already ships.
const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = path.join(rootDir, "scripts", "fixtures", "tizen-app-update");
const appUpdateDir = path.join(rootDir, "services", "tizen", "app-update");
const { signWgt } = require(path.join(appUpdateDir, "wgt-sign.cjs"));
const { readPkcs12 } = require(path.join(appUpdateDir, "pkcs12.cjs"));
const wgtZip = require(path.join(appUpdateDir, "wgt-zip.cjs"));
const { password } = JSON.parse(readFileSync(path.join(fixtureDir, "identities.json"), "utf8"));

function fixture(...parts) {
  return readFileSync(path.join(fixtureDir, ...parts));
}

const identity = {
  author: readPkcs12(fixture("author-forge.p12"), password),
  distributor: readPkcs12(fixture("distributor-forge.p12"), password)
};

function entryText(entries, name) {
  const entry = entries.find((item) => item.name === name);
  assert.ok(entry, `${name} is missing`);
  return wgtZip.inflateEntry(entry).toString("utf8");
}

test("author signature matches installer byte for byte", () => {
  const signed = wgtZip.readZip(signWgt(fixture("signer", "unsigned-widget.bin"), identity));
  assert.equal(
    entryText(signed, "author-signature.xml"),
    fixture("signer", "author-signature.xml").toString("utf8")
  );
});

test("distributor signature matches installer byte for byte", () => {
  const signed = wgtZip.readZip(signWgt(fixture("signer", "unsigned-widget.bin"), identity));
  assert.equal(
    entryText(signed, "signature1.xml"),
    fixture("signer", "signature1.xml").toString("utf8")
  );
});

test("keeps other entries raw", () => {
  const source = wgtZip.readZip(fixture("signer", "unsigned-widget.bin"));
  const signed = wgtZip.readZip(signWgt(fixture("signer", "unsigned-widget.bin"), identity));
  source.forEach((entry) => {
    const copy = signed.find((item) => item.name === entry.name);
    assert.ok(copy, `${entry.name} was dropped`);
    assert.ok(copy.raw.equals(entry.raw), `${entry.name} was recompressed`);
  });
});

test("replaces old signatures", () => {
  const once = signWgt(fixture("signer", "unsigned-widget.bin"), identity);
  const withExtra = wgtZip.writeZip(
    wgtZip.readZip(once).concat([{ name: "signature2.xml", data: Buffer.from("<old/>") }])
  );
  const twice = wgtZip.readZip(signWgt(withExtra, identity));
  const names = twice.map((entry) => entry.name);
  assert.equal(names.filter((name) => name === "author-signature.xml").length, 1);
  assert.equal(names.filter((name) => /^signature\d+\.xml$/.test(name)).length, 1);
  assert.equal(
    entryText(twice, "signature1.xml"),
    fixture("signer", "signature1.xml").toString("utf8")
  );
});

test("signature verifies with the leaf certificate", () => {
  const signed = wgtZip.readZip(signWgt(fixture("signer", "unsigned-widget.bin"), identity));
  const xml = entryText(signed, "author-signature.xml");
  const signedInfo = xml
    .slice(xml.indexOf("<SignedInfo>"), xml.indexOf("</SignedInfo>") + "</SignedInfo>".length)
    .replace("<SignedInfo>", '<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">');
  const value = xml.match(/<SignatureValue>([\s\S]*?)<\/SignatureValue>/)[1].replace(/\s+/g, "");
  const leafPem = new crypto.X509Certificate(identity.author.chain[0]).toString();
  assert.ok(crypto.createVerify("RSA-SHA512").update(signedInfo).verify(leafPem, value, "base64"));
});
