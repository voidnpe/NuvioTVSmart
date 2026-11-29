import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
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

function hasOpenssl() {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch (_) {
    return false;
  }
}

test(
  "a PBKDF2 round count far above any real identity is refused before it runs",
  {
    skip: !hasOpenssl() && "openssl is not installed"
  },
  () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-p12-"));
    try {
      const key = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey;
      writeFileSync(path.join(dir, "key.pem"), key.export({ type: "pkcs8", format: "pem" }));
      execFileSync(
        "openssl",
        [
          "req",
          "-new",
          "-x509",
          "-key",
          path.join(dir, "key.pem"),
          "-subj",
          "/CN=test",
          "-days",
          "1",
          "-out",
          path.join(dir, "cert.pem")
        ],
        { stdio: "ignore" }
      );
      execFileSync(
        "openssl",
        [
          "pkcs12",
          "-export",
          "-keypbe",
          "AES-128-CBC",
          "-certpbe",
          "NONE",
          "-iter",
          "300000",
          "-inkey",
          path.join(dir, "key.pem"),
          "-in",
          path.join(dir, "cert.pem"),
          "-passout",
          "pass:secret",
          "-out",
          path.join(dir, "slow.p12")
        ],
        { stdio: "ignore" }
      );
      const started = Date.now();
      assert.throws(
        () => readPkcs12(readFileSync(path.join(dir, "slow.p12")), "secret"),
        (error) => error.code === "UNSUPPORTED_IDENTITY_FORMAT" && /round count/.test(error.message)
      );
      assert.ok(Date.now() - started < 100);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
