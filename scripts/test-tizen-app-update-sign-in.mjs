import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const signInModule = require(path.join(rootDir, "services", "tizen", "app-update", "sign-in.cjs"));

const ANSWER = JSON.stringify({
  access_token: "token-1",
  userId: "user-1",
  inputEmailID: "nuvio@example.invalid"
});

// The sign-in page on a free loopback port instead of 0.0.0.0:2712.
function setup(overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-sign-in-"));
  // Nuvio's private data folder, which the TV makes at install.
  mkdirSync(path.join(dir, "data"));
  const servers = [];
  const timers = [];
  const requests = [];
  const deps = {
    address: () => "192.0.2.10",
    randomCode: () => "c0de",
    createServer: (handler) => {
      const server = http.createServer(handler);
      const listen = server.listen.bind(server);
      server.listen = () => listen(0, "127.0.0.1");
      servers.push(server);
      return server;
    },
    readDuid: (callback) => setImmediate(() => callback("TESTDUID01")),
    generateKeyPair: () => ({ privateKeyPem: "KEY", publicKeyDer: Buffer.from([0x30]) }),
    requestIdentity: (options, callback) => {
      requests.push(options);
      setImmediate(() => callback(null, { version: 1, duid: options.duid }));
    },
    identityPath: path.join(dir, "data", "tizen-signing-identity.json"),
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
    ...overrides
  };
  const signIn = signInModule.createSignIn(deps);
  const call = (action, payload = {}) =>
    new Promise((resolve) => signIn[action](payload, (status, body) => resolve(body)));
  let lastPort = null;
  const fetchPage = async (pathname, options) => {
    const server = servers.at(-1);
    if (server.listening) lastPort = server.address().port;
    else if (lastPort === null)
      lastPort = await once(server, "listening").then(() => server.address().port);
    const response = await fetch(`http://127.0.0.1:${lastPort}${pathname}`, options);
    return { status: response.status, text: await response.text() };
  };
  const post = (pathname, answer) =>
    fetchPage(pathname, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ answer }).toString()
    });
  const settle = async (state) => {
    for (let i = 0; i < 50; i++) {
      const body = await call("status");
      if (body.state === state) return body;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return call("status");
  };
  return {
    deps,
    call,
    fetchPage,
    post,
    settle,
    timers,
    requests,
    servers,
    cleanup: () => {
      servers.forEach((server) => server.close());
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test("begin opens the phone page at the TV's address", async () => {
  const t = setup();
  try {
    const body = await t.call("begin");
    assert.equal(body.state, "waiting");
    assert.equal(body.phoneUrl, "http://192.0.2.10:2712/nuvio-sign-in/c0de");
    const page = await t.fetchPage("/nuvio-sign-in/c0de");
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(signInModule.SAMSUNG_SIGN_IN_URL.replace(/&/g, "&#38;")));
    assert.ok(page.text.includes('name="answer"'));
  } finally {
    t.cleanup();
  }
});

test("only the session's own address answers", async () => {
  const t = setup();
  try {
    await t.call("begin");
    assert.equal((await t.fetchPage("/nuvio-sign-in/other")).status, 404);
    assert.equal((await t.fetchPage("/")).status, 404);
  } finally {
    t.cleanup();
  }
});

test("the page uses the strings Nuvio sends", async () => {
  const t = setup();
  try {
    await t.call("begin", { strings: { title: "Crea un certificato <firma>" } });
    const page = await t.fetchPage("/nuvio-sign-in/c0de");
    assert.ok(page.text.includes("Crea un certificato &#60;firma&#62;"));
  } finally {
    t.cleanup();
  }
});

test("pasting Samsung's answer creates and saves the identity", async () => {
  const t = setup();
  try {
    await t.call("begin");
    const page = await t.post("/nuvio-sign-in/c0de", ANSWER);
    assert.equal(page.status, 200);
    const body = await t.settle("done");
    assert.equal(body.state, "done");
    assert.equal(body.email, "n…@example.invalid");
    assert.equal(t.requests[0].accessToken, "token-1");
    assert.equal(t.requests[0].userId, "user-1");
    assert.equal(t.requests[0].duid, "TESTDUID01");
    assert.deepEqual(JSON.parse(readFileSync(t.deps.identityPath, "utf8")), {
      version: 1,
      duid: "TESTDUID01"
    });
    assert.equal(statSync(t.deps.identityPath).mode & 0o777, 0o600);
    // The page closes with the session.
    await assert.rejects(t.fetchPage("/nuvio-sign-in/c0de"));
  } finally {
    t.cleanup();
  }
});

test("the address Samsung tried to open works as well", async () => {
  const t = setup();
  try {
    await t.call("begin");
    await t.post(
      "/nuvio-sign-in/c0de",
      `http://localhost:4794/signin/callback?code=${encodeURIComponent(ANSWER)}`
    );
    assert.equal((await t.settle("done")).state, "done");
  } finally {
    t.cleanup();
  }
});

test("anything else keeps the page open with a hint", async () => {
  const t = setup();
  try {
    await t.call("begin");
    const page = await t.post("/nuvio-sign-in/c0de", "hello");
    assert.equal(page.status, 400);
    assert.ok(page.text.includes("not Samsung"));
    assert.equal((await t.call("status")).state, "waiting");
  } finally {
    t.cleanup();
  }
});

test("Samsung's refusal is reported and nothing is saved", async () => {
  const t = setup({
    requestIdentity: (options, callback) => {
      const error = new Error("refused");
      error.code = "CERT_REFUSED";
      setImmediate(() => callback(error));
    }
  });
  try {
    await t.call("begin");
    await t.post("/nuvio-sign-in/c0de", ANSWER);
    const body = await t.settle("failed");
    assert.equal(body.errorCode, "CERT_REFUSED");
    assert.equal(existsSync(t.deps.identityPath), false);
  } finally {
    t.cleanup();
  }
});

test("a runtime that cannot make keys asks Nuvio for them before the sign-in", async () => {
  const t = setup({
    canGenerateKeys: () => false,
    generateKeyPair: () => {
      throw Object.assign(new Error("no keygen"), { code: "KEYGEN_UNAVAILABLE" });
    }
  });
  try {
    const asked = await t.call("begin");
    assert.equal(asked.returnValue, false);
    assert.equal(asked.errorCode, "KEYS_NEEDED");
    assert.equal(t.servers.length, 0);
    const role = (pem) => ({
      privateKeyPem: pem,
      publicKeyDer: Buffer.from([0x30, 0]).toString("base64")
    });
    await t.call("begin", { keys: { author: role("A"), distributor: role("D") } });
    await t.post("/nuvio-sign-in/c0de", ANSWER);
    await t.settle("done");
    assert.equal(t.requests[0].keys.author.privateKeyPem, "A");
    assert.deepEqual(t.requests[0].keys.distributor.publicKeyDer, Buffer.from([0x30, 0]));
  } finally {
    t.cleanup();
  }
});

test("keys from the caller are ignored where the TV makes its own", async () => {
  const t = setup({ canGenerateKeys: () => true });
  try {
    const role = (pem) => ({ privateKeyPem: pem, publicKeyDer: "MAA=" });
    await t.call("begin", { keys: { author: role("CALLER"), distributor: role("CALLER") } });
    await t.post("/nuvio-sign-in/c0de", ANSWER);
    await t.settle("done");
    assert.equal(t.requests[0].keys.author.privateKeyPem, "KEY");
  } finally {
    t.cleanup();
  }
});

test("the QR code uses the address the TV reports when it is one of its own", async () => {
  const seen = [];
  const t = setup({
    address: (preferred) => {
      seen.push(preferred);
      return "192.0.2.10";
    }
  });
  try {
    await t.call("begin", { address: "192.0.2.10" });
    assert.deepEqual(seen, ["192.0.2.10"]);
  } finally {
    t.cleanup();
  }
});

test("the sign-in page refuses plugin fetches", async () => {
  const t = setup();
  try {
    await t.call("begin");
    const page = await t.fetchPage("/nuvio-sign-in/c0de", {
      headers: { "X-Nuvio-Plugin-Fetch": "1" }
    });
    assert.equal(page.status, 404);
    assert.equal((await t.fetchPage("/nuvio-sign-in/c0de")).status, 200);
  } finally {
    t.cleanup();
  }
});

test("the identity is not written through a link left in its place", async () => {
  const t = setup();
  try {
    mkdirSync(path.dirname(t.deps.identityPath), { recursive: true });
    const victim = path.join(path.dirname(t.deps.identityPath), "victim");
    writeFileSync(victim, "keep");
    symlinkSync(victim, t.deps.identityPath);
    await t.call("begin");
    await t.post("/nuvio-sign-in/c0de", ANSWER);
    await t.settle("done");
    assert.equal(readFileSync(victim, "utf8"), "keep");
    assert.equal(JSON.parse(readFileSync(t.deps.identityPath, "utf8")).duid, "TESTDUID01");
  } finally {
    t.cleanup();
  }
});

test("a session expires and cancel closes the page", async () => {
  const t = setup();
  try {
    await t.call("begin");
    t.timers[0]();
    assert.equal((await t.call("status")).state, "expired");
    await t.call("begin");
    assert.equal((await t.call("cancel")).state, "cancelled");
    // Cancelled before the listener was up: it must not stay open.
    const server = t.servers.at(-1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(server.listening, false);
  } finally {
    t.cleanup();
  }
});

test("a sign-in past its time expires even when its timer was frozen", async () => {
  let clock = 1000;
  const t = setup({ now: () => clock });
  try {
    await t.call("begin");
    clock += 5 * 60 * 1000 - 1;
    assert.equal((await t.call("status")).state, "waiting");
    clock += 1;
    assert.equal((await t.call("status")).state, "expired");
  } finally {
    t.cleanup();
  }
});

test("a second begin while waiting returns the same session", async () => {
  const t = setup();
  try {
    const first = await t.call("begin");
    const second = await t.call("begin");
    assert.equal(second.sessionId, first.sessionId);
    assert.equal(t.servers.length, 1);
  } finally {
    t.cleanup();
  }
});

test("emails are masked for the TV screen", () => {
  assert.equal(signInModule.maskEmail("nuvio@example.invalid"), "n…@example.invalid");
  assert.equal(signInModule.maskEmail("user-1"), "u…");
  assert.equal(signInModule.maskEmail(""), "");
});

test("an oversized answer is refused at once", async () => {
  const t = setup();
  try {
    await t.call("begin");
    const page = await t.post("/nuvio-sign-in/c0de", "x".repeat(64 * 1024)).catch(() => null);
    if (page) assert.equal(page.status, 413);
    assert.equal((await t.call("status")).state, "waiting");
  } finally {
    t.cleanup();
  }
});

test("a new identity replaces an old file and stays private", async () => {
  const t = setup();
  try {
    mkdirSync(path.dirname(t.deps.identityPath), { recursive: true });
    writeFileSync(t.deps.identityPath, "old", { mode: 0o644 });
    await t.call("begin");
    await t.post("/nuvio-sign-in/c0de", ANSWER);
    await t.settle("done");
    assert.equal(JSON.parse(readFileSync(t.deps.identityPath, "utf8")).duid, "TESTDUID01");
    assert.equal(statSync(t.deps.identityPath).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(path.dirname(t.deps.identityPath)), [
      path.basename(t.deps.identityPath)
    ]);
  } finally {
    t.cleanup();
  }
});

test("a phone holding an idle connection does not keep the page open", async () => {
  const t = setup();
  try {
    await t.call("begin");
    await t.fetchPage("/nuvio-sign-in/c0de");
    const server = t.servers.at(-1);
    const idle = net.connect(server.address().port, "127.0.0.1");
    await once(idle, "connect");
    await t.call("cancel");
    await once(idle, "close");
    assert.equal(server.listening, false);
  } finally {
    t.cleanup();
  }
});

test("without Nuvio's private folder the identity is not kept anywhere", async () => {
  // The source tree has no installed config.xml, so no private folder.
  const t = setup({ identityPath: undefined });
  try {
    await t.call("begin");
    await t.post("/nuvio-sign-in/c0de", ANSWER);
    const body = await t.settle("failed");
    assert.equal(body.errorCode, "CERT_SAVE_FAILED");
  } finally {
    t.cleanup();
  }
});
