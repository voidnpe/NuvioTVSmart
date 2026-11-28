import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appUpdateDir = path.join(rootDir, "services", "tizen", "app-update");
const samsungCert = require(path.join(appUpdateDir, "samsung-cert.cjs"));

// Walks DER just far enough to split a CertificationRequest into its parts.
function readTlv(buffer, offset = 0) {
  let length = buffer[offset + 1];
  let start = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    length = buffer.readUIntBE(start, count);
    start += count;
  }
  return {
    tag: buffer[offset],
    start,
    end: start + length,
    raw: buffer.subarray(offset, start + length)
  };
}

function children(buffer, node) {
  const list = [];
  for (let offset = node.start; offset < node.end;) {
    const child = readTlv(buffer, offset);
    list.push(child);
    offset = child.end;
  }
  return list;
}

function opensslAvailable() {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch (_) {
    return false;
  }
}

const keys = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyPair = {
  privateKeyPem: keys.privateKey.export({ type: "pkcs8", format: "pem" }),
  publicKeyDer: keys.publicKey.export({ type: "spki", format: "der" })
};

test("the CSR signature verifies with its own public key", () => {
  const csr = samsungCert.buildCsr({
    keys: keyPair,
    subject: [["2.5.4.3", "Nuvio"]],
    sanUris: []
  });
  const top = readTlv(csr);
  const [info, algorithm, signature] = children(csr, top);
  assert.equal(info.tag, 0x30);
  assert.ok(
    algorithm.raw.includes(Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0d]))
  );
  // BIT STRING with no unused bits.
  const signatureBytes = csr.subarray(signature.start + 1, signature.end);
  assert.ok(
    crypto.verify("sha512", info.raw, keys.publicKey, signatureBytes),
    "SHA512withRSA over CertificationRequestInfo"
  );
});

test("the distributor CSR carries the email and the TV in its subject alternative names", (t) => {
  const csr = samsungCert.buildDistributorCsr(keyPair, {
    email: "nuvio@example.invalid",
    duid: "TESTDUID01"
  });
  const text = csr.toString("latin1");
  assert.ok(text.includes("TizenSDK"));
  assert.ok(text.includes("nuvio@example.invalid"));
  assert.ok(text.includes("URN:tizen:packageid="));
  assert.ok(text.includes("URN:tizen:deviceid=TESTDUID01"));
  if (!opensslAvailable()) return t.skip("openssl is not installed");
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-csr-"));
  try {
    writeFileSync(path.join(dir, "d.csr"), csr);
    const out = execFileSync(
      "openssl",
      ["req", "-inform", "DER", "-in", path.join(dir, "d.csr"), "-noout", "-text", "-verify"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    );
    assert.match(out, /Subject: CN\s*=\s*TizenSDK, emailAddress\s*=\s*nuvio@example\.invalid/);
    assert.match(out, /URI:URN:tizen:deviceid=TESTDUID01/);
    assert.match(out, /sha512WithRSAEncryption/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the author CSR names Nuvio", () => {
  const csr = samsungCert.buildAuthorCsr(keyPair);
  assert.ok(csr.toString("latin1").includes("Nuvio"));
  assert.ok(!csr.toString("latin1").includes("URN:tizen"));
});

// A fake Samsung CA endpoint: records each multipart form and answers a PEM.
function fakeSamsung(answers) {
  const calls = [];
  const request = (url, options, body, callback) => {
    calls.push({ url, headers: options.headers, body: body.toString("latin1") });
    const response = new PassThrough();
    const answer = answers[url];
    response.statusCode = answer.status || 200;
    response.headers = {};
    setImmediate(() => {
      callback(null, response);
      response.end(answer.body);
    });
  };
  return { calls, request };
}

function pem(der) {
  return `-----BEGIN CERTIFICATE-----\n${der.toString("base64").replace(/(.{64})/g, "$1\n")}\n-----END CERTIFICATE-----\n`;
}

test("requests both certificates with the fields Samsung's tools send", async () => {
  const author = "https://svdca.samsungqbe.com/apis/v3/authors";
  const distributor = "https://svdca.samsungqbe.com/apis/v3/distributors";
  const samsung = fakeSamsung({
    [author]: { body: pem(Buffer.from("AUTHORLEAF")) },
    [distributor]: { body: pem(Buffer.from("DISTRIBUTORLEAF")) }
  });
  const identity = await new Promise((resolve, reject) =>
    samsungCert.requestIdentity(
      {
        accessToken: "token-1",
        userId: "user-1",
        email: "nuvio@example.invalid",
        duid: "TESTDUID01",
        keys: { author: keyPair, distributor: keyPair },
        request: samsung.request,
        now: () => "2026-11-28T00:00:00.000Z"
      },
      (error, value) => (error ? reject(error) : resolve(value))
    )
  );
  assert.deepEqual(
    samsung.calls.map((call) => call.url),
    [author, distributor]
  );
  for (const call of samsung.calls) {
    assert.match(call.headers["Content-Type"], /^multipart\/form-data; boundary=/);
    assert.match(call.body, /name="access_token"\r\n\r\ntoken-1\r\n/);
    assert.match(call.body, /name="user_id"\r\n\r\nuser-1\r\n/);
    assert.match(call.body, /name="platform"\r\n\r\nVD\r\n/);
    assert.match(
      call.body,
      /name="csr"; filename="(author|distributor)\.csr"\r\nContent-Type: application\/octet-stream/
    );
  }
  assert.match(samsung.calls[1].body, /name="privilege_level"\r\n\r\nPartner\r\n/);
  assert.match(samsung.calls[1].body, /name="developer_type"\r\n\r\nIndividual\r\n/);
  assert.equal(identity.version, 1);
  assert.equal(identity.duid, "TESTDUID01");
  assert.equal(identity.author.key, keyPair.privateKeyPem);
  assert.equal(Buffer.from(identity.author.chain[0], "base64").toString(), "AUTHORLEAF");
  assert.equal(Buffer.from(identity.distributor.chain[0], "base64").toString(), "DISTRIBUTORLEAF");
  // Each leaf is followed by the Samsung CA that issues it.
  const authorCa = readFileSync(
    path.join(appUpdateDir, "ca", "vd_tizen_dev_author_ca.cer"),
    "utf8"
  );
  assert.equal(identity.author.chain.length, 2);
  assert.ok(authorCa.includes(identity.author.chain[1].slice(0, 40)));
});

test("a refused request reports Samsung's answer", async () => {
  const author = "https://svdca.samsungqbe.com/apis/v3/authors";
  const samsung = fakeSamsung({ [author]: { status: 401, body: "invalid token" } });
  const error = await new Promise((resolve) =>
    samsungCert.requestIdentity(
      {
        accessToken: "x",
        userId: "y",
        email: "e",
        duid: "D",
        keys: { author: keyPair, distributor: keyPair },
        request: samsung.request
      },
      resolve
    )
  );
  assert.equal(error.code, "CERT_REFUSED");
  assert.match(error.message, /invalid token/);
});

test("access info is read from JSON, a query string or the whole callback address", () => {
  const expected = { accessToken: "AT", userId: "U1", email: "a@b.c" };
  assert.deepEqual(
    samsungCert.parseAccessInfo('{"access_token":"AT","userId":"U1","inputEmailID":"a@b.c"}'),
    expected
  );
  assert.deepEqual(
    samsungCert.parseAccessInfo("access_token=AT&userId=U1&inputEmailID=a%40b.c"),
    expected
  );
  assert.deepEqual(
    samsungCert.parseAccessInfo(
      "http://localhost:4794/signin/callback?code=" +
        encodeURIComponent('{"access_token":"AT","userId":"U1","inputEmailID":"a@b.c"}')
    ),
    expected
  );
  assert.equal(samsungCert.parseAccessInfo("nothing useful"), null);
});

test("new key pairs come from the runtime when it can make them", () => {
  const pair = samsungCert.generateKeyPair();
  assert.match(pair.privateKeyPem, /^-----BEGIN PRIVATE KEY-----/);
  assert.equal(pair.publicKeyDer[0], 0x30);
});

test("an answer whose body stalls after the headers fails instead of hanging", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = new PassThrough();
  stalled.statusCode = 200;
  stalled.headers = {};
  const result = new Promise((resolve) =>
    samsungCert.requestIdentity(
      {
        accessToken: "x",
        userId: "y",
        email: "e",
        duid: "D",
        keys: { author: keyPair, distributor: keyPair },
        request: (url, options, body, callback) => callback(null, stalled)
      },
      resolve
    )
  );
  stalled.write("-----BEGIN CERT");
  t.mock.timers.tick(61000);
  const error = await result;
  assert.equal(error.code, "CERT_REQUEST_FAILED");
});
