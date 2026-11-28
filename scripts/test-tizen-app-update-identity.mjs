import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = path.join(rootDir, "scripts", "fixtures", "tizen-app-update");
const appUpdateDir = path.join(rootDir, "services", "tizen", "app-update");
const { findIdentity, readInstalledAuthorCert } = require(path.join(appUpdateDir, "identity.cjs"));
const { readPkcs12 } = require(path.join(appUpdateDir, "pkcs12.cjs"));
const fixtures = JSON.parse(readFileSync(path.join(fixtureDir, "identities.json"), "utf8"));

const authorP12 = readFileSync(path.join(fixtureDir, "author-forge.p12"));
const distributorP12 = readFileSync(path.join(fixtureDir, "distributor-forge.p12"));
const author = readPkcs12(authorP12, fixtures.password);
const distributor = readPkcs12(distributorP12, fixtures.password);
const authorLeaf = Buffer.from(fixtures.author[0], "base64");
// A different author certificate: the distributor leaf will do.
const otherLeaf = Buffer.from(fixtures.distributor[0], "base64");

function nuvioFile(keys = { author, distributor }) {
  const role = (identity) => ({
    key: identity.keyPem,
    chain: identity.chain.map((der) => der.toString("base64"))
  });
  return JSON.stringify({
    version: 1,
    duid: "TEST-DUID",
    email: "test@example.invalid",
    author: role(keys.author),
    distributor: role(keys.distributor),
    createdAt: "2026-11-28T00:00:00Z"
  });
}

function tizenBrewFile() {
  return JSON.stringify({
    authorCert: authorP12.toString("base64"),
    distributorCert: distributorP12.toString("base64"),
    password: fixtures.password
  });
}

function withFiles(contents, run) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-identity-"));
  const files = {
    nuvio: path.join(dir, "tizen-signing-identity.json"),
    tizenbrew: path.join(dir, "tizenbrewInstallerConfig.json")
  };
  if (contents.nuvio) writeFileSync(files.nuvio, contents.nuvio);
  if (contents.tizenbrew) writeFileSync(files.tizenbrew, contents.tizenbrew);
  try {
    return run(files, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("prefers the nuvio file", () => {
  withFiles({ nuvio: nuvioFile(), tizenbrew: tizenBrewFile() }, (files) => {
    const result = findIdentity({ installedAuthorCert: authorLeaf, files });
    assert.equal(result.source, "nuvio");
    assert.equal(result.matchesInstalled, true);
    assert.equal(result.identity.author.keyPem, author.keyPem);
    assert.ok(result.identity.distributor.chain[0].equals(distributor.chain[0]));
  });
});

test("falls back to the tizenbrew file", () => {
  withFiles({ tizenbrew: tizenBrewFile() }, (files) => {
    const result = findIdentity({ installedAuthorCert: authorLeaf, files });
    assert.equal(result.source, "tizenbrew");
    assert.equal(result.matchesInstalled, true);
  });
});

test("an identity that matches the installed app wins over file order", () => {
  const swapped = nuvioFile({ author: distributor, distributor: author });
  withFiles({ nuvio: swapped, tizenbrew: tizenBrewFile() }, (files) => {
    const result = findIdentity({ installedAuthorCert: authorLeaf, files });
    assert.equal(result.source, "tizenbrew");
    assert.equal(result.matchesInstalled, true);
  });
});

test("matchesInstalled is false when no identity signed the installed app", () => {
  withFiles({ nuvio: nuvioFile() }, (files) => {
    const result = findIdentity({ installedAuthorCert: otherLeaf, files });
    assert.equal(result.source, "nuvio");
    assert.equal(result.matchesInstalled, false);
  });
});

test("matchesInstalled is null when the installed certificate is unknown", () => {
  withFiles({ nuvio: nuvioFile() }, (files) => {
    const result = findIdentity({ installedAuthorCert: null, files });
    assert.equal(result.source, "nuvio");
    assert.equal(result.matchesInstalled, null);
  });
});

test("an unreadable tizenbrew file is reported while the nuvio file is used", () => {
  const broken = JSON.stringify({ authorCert: "AAAA", distributorCert: "AAAA", password: "x" });
  withFiles({ nuvio: nuvioFile(), tizenbrew: broken }, (files) => {
    const result = findIdentity({ installedAuthorCert: otherLeaf, files });
    assert.equal(result.source, "nuvio");
    assert.deepEqual(result.problems, [
      { source: "tizenbrew", code: "UNSUPPORTED_IDENTITY_FORMAT" }
    ]);
  });
});

test("no files gives source null", () => {
  withFiles({}, (files) => {
    const result = findIdentity({ installedAuthorCert: authorLeaf, files });
    assert.equal(result.source, null);
    assert.equal(result.identity, null);
    assert.equal(result.matchesInstalled, null);
    assert.deepEqual(result.problems, []);
  });
});

test("reads the installed author certificate", () => {
  withFiles({}, (files, dir) => {
    const wrapped = authorLeaf.toString("base64").replace(/(.{76})/g, "$1\n");
    writeFileSync(
      path.join(dir, "author-signature.xml"),
      `<Signature><KeyInfo>\n<X509Data>\n<X509Certificate>\n${wrapped}\n</X509Certificate>\n<X509Certificate>\nAAAA\n</X509Certificate></X509Data></KeyInfo></Signature>`
    );
    assert.ok(readInstalledAuthorCert(dir).equals(authorLeaf));
    assert.equal(readInstalledAuthorCert(path.join(dir, "missing")), null);
  });
});
