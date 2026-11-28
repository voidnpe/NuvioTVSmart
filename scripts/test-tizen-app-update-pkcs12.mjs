import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Fixtures are throw-away identities; scripts/fixtures/tizen-app-update/README.md
// says how each one was made.
const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = path.join(rootDir, "scripts", "fixtures", "tizen-app-update");
const { readPkcs12 } = require(path.join(rootDir, "services", "tizen", "app-update", "pkcs12.cjs"));
const identities = JSON.parse(readFileSync(path.join(fixtureDir, "identities.json"), "utf8"));

function fixture(name) {
  return readFileSync(path.join(fixtureDir, name));
}

function assertUsableIdentity(identity, expectedChain) {
  assert.deepEqual(
    identity.chain.map((der) => der.toString("base64")),
    expectedChain
  );
  assert.match(identity.keyPem, /^-----BEGIN PRIVATE KEY-----\n/);
  const signature = crypto.createSign("RSA-SHA512").update("x").sign(identity.keyPem);
  const leafPem = new crypto.X509Certificate(identity.chain[0]).toString();
  assert.ok(crypto.createVerify("RSA-SHA512").update("x").verify(leafPem, signature));
}

test("reads forge default identity", () => {
  assertUsableIdentity(
    readPkcs12(fixture("author-forge.p12"), identities.password),
    identities.author
  );
  assertUsableIdentity(
    readPkcs12(fixture("distributor-forge.p12"), identities.password),
    identities.distributor
  );
});

test("reads openssl AES identity", () => {
  assertUsableIdentity(
    readPkcs12(fixture("author-openssl.p12"), identities.password),
    identities.author
  );
});

test("wrong password", () => {
  assert.throws(
    () => readPkcs12(fixture("author-forge.p12"), "not-the-password"),
    (error) => error.code === "BAD_PASSWORD"
  );
});

test("3DES identity is reported as unsupported", () => {
  assert.throws(
    () => readPkcs12(fixture("author-3des.p12"), identities.password),
    (error) => error.code === "UNSUPPORTED_IDENTITY_FORMAT"
  );
});

test("damaged data is reported as unsupported", () => {
  assert.throws(
    () => readPkcs12(fixture("author-forge.p12").subarray(0, 200), identities.password),
    (error) => error.code === "UNSUPPORTED_IDENTITY_FORMAT"
  );
});
