import assert from "node:assert/strict";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sdb = require(path.join(rootDir, "services", "tizen", "app-update", "sdb.cjs"));
const { sdbShell } = sdb;

const command = (name) => Buffer.from(name).readUInt32LE(0);
const CNXN = command("CNXN");
const OPEN = command("OPEN");
const OKAY = command("OKAY");
const WRTE = command("WRTE");
const CLSE = command("CLSE");

function packet(cmd, arg0, arg1, data = Buffer.alloc(0)) {
  const header = Buffer.alloc(24);
  header.writeUInt32LE(cmd, 0);
  header.writeUInt32LE(arg0, 4);
  header.writeUInt32LE(arg1, 8);
  header.writeUInt32LE(data.length, 12);
  header.writeUInt32LE(
    data.reduce((sum, byte) => (sum + byte) >>> 0, 0),
    16
  );
  header.writeUInt32LE((cmd ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([header, data]);
}

// A fake sdbd: answers CNXN, accepts one OPEN and replies with `chunks`.
function fakeSdbd({ chunks = [], close = true, silent = false } = {}) {
  const seen = { opened: "", okays: 0, closes: 0 };
  const server = net.createServer((socket) => {
    let pending = Buffer.alloc(0);
    socket.on("data", (data) => {
      pending = Buffer.concat([pending, data]);
      while (pending.length >= 24) {
        const length = pending.readUInt32LE(12);
        if (pending.length < 24 + length) return;
        const cmd = pending.readUInt32LE(0);
        const localId = pending.readUInt32LE(4);
        const body = pending.subarray(24, 24 + length);
        pending = pending.subarray(24 + length);
        if (silent) continue;
        if (cmd === CNXN) {
          socket.write(packet(CNXN, 0x01000000, 4096, Buffer.from("device::\0")));
        } else if (cmd === OPEN) {
          seen.opened = body.toString("utf8");
          socket.write(packet(OKAY, 77, localId));
          chunks.forEach((chunk) => socket.write(packet(WRTE, 77, localId, Buffer.from(chunk))));
          if (close) socket.write(packet(CLSE, 77, localId));
        } else if (cmd === OKAY) {
          seen.okays += 1;
        } else if (cmd === CLSE) {
          seen.closes += 1;
        }
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, seen }))
  );
}

function run(commandLine, options) {
  return new Promise((resolve) =>
    sdbShell(commandLine, options, (error, output) => resolve({ error, output }))
  );
}

test("runs a shell command", async () => {
  const sdbd = await fakeSdbd({ chunks: ["ABC123\n"] });
  const result = await run("0 getduid", { port: sdbd.port });
  sdbd.server.close();
  assert.equal(result.error, null);
  assert.equal(result.output, "ABC123\n");
  assert.equal(sdbd.seen.opened, "shell:0 getduid\0");
});

test("acknowledges every WRTE", async () => {
  const sdbd = await fakeSdbd({ chunks: ["one ", "two ", "three"] });
  const result = await run("0 getduid", { port: sdbd.port });
  await new Promise((resolve) => setTimeout(resolve, 20));
  sdbd.server.close();
  assert.equal(result.output, "one two three");
  assert.equal(sdbd.seen.okays, 3);
});

test("unreachable", async () => {
  const probe = net.createServer();
  const port = await new Promise((resolve) =>
    probe.listen(0, "127.0.0.1", () => resolve(probe.address().port))
  );
  await new Promise((resolve) => probe.close(resolve));
  const result = await run("0 getduid", { port });
  assert.equal(result.error.code, "SDB_UNREACHABLE");
});

test("timeout", async () => {
  const sdbd = await fakeSdbd({ silent: true });
  const result = await run("0 getduid", { port: sdbd.port, timeoutMs: 150 });
  sdbd.server.close();
  assert.equal(result.error.code, "SDB_TIMEOUT");
});

test("install resolves on spend time", async () => {
  const sdbd = await fakeSdbd({
    chunks: ["installing[100%]\n", "spend time for wascmd is [5123]ms\n"],
    close: false
  });
  const result = await run("0 vd_appinstall NuvioTV001 /tmp/x.wgt", {
    port: sdbd.port,
    doneMarker: /spend time/
  });
  sdbd.server.close();
  assert.equal(result.error, null);
  assert.match(result.output, /spend time for wascmd/);
});

test("a connection reset before sdbd takes the command is retried", async () => {
  let connections = 0;
  const sdbd = await fakeSdbd({ chunks: ["ABC123\n"] });
  // A front that resets the first connection, as sdbd does while it is
  // still closing the previous session, then passes the rest through.
  const front = net.createServer((socket) => {
    connections += 1;
    if (connections === 1) {
      socket.resetAndDestroy();
      return;
    }
    const upstream = net.connect(sdbd.port, "127.0.0.1");
    socket.pipe(upstream).pipe(socket);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
  });
  const port = await new Promise((resolve) =>
    front.listen(0, "127.0.0.1", () => resolve(front.address().port))
  );
  const result = await run("0 getduid", { port });
  front.close();
  sdbd.server.close();
  assert.equal(result.error, null);
  assert.equal(result.output, "ABC123\n");
  assert.equal(connections, 2);
});

test("connection closed before the command finished", async () => {
  const server = net.createServer((socket) => socket.destroy());
  const port = await new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port))
  );
  const result = await run("0 getduid", { port });
  server.close();
  assert.equal(result.error.code, "SDB_CLOSED");
});

test("a package command cut short after sdbd took it says it was accepted", async () => {
  const sdbd = await fakeSdbd({ chunks: ["launch app NuvioUpdtr.Updater\n"] });
  const result = await new Promise((resolve) =>
    sdb.packageCommand("0 was_execute NuvioUpdtr.Updater", { port: sdbd.port }, (error, value) =>
      resolve(value)
    )
  );
  sdbd.server.close();
  assert.equal(result.ok, false);
  assert.equal(result.accepted, true);
});

test("a package command waits for the end of a result line split over two packets", async () => {
  const sdbd = await fakeSdbd({
    chunks: ["install failed[118", ", -11], reason: Author certificate not match\n"],
    close: false
  });
  const result = await new Promise((resolve) =>
    sdb.packageCommand(
      "0 vd_appinstall NuvioTV001 /tmp/x.wgt",
      { port: sdbd.port },
      (error, value) => resolve(value)
    )
  );
  sdbd.server.close();
  assert.equal(result.code, "INSTALL_REFUSED_AUTHOR");
});

test("package command output is read like the installer reads it", () => {
  const { parsePackageOutput } = require(
    path.join(rootDir, "services", "tizen", "app-update", "sdb.cjs")
  );
  assert.deepEqual(parsePackageOutput("installing[50]\nspend time for wascmd is [5123]ms\n"), {
    ok: true,
    code: null,
    line: ""
  });
  assert.equal(parsePackageOutput("install failed[118012]\n").code, "INSTALL_REFUSED_CERT");
  // Wording of a Tizen 9 QN90C (2026) refusing an update from another author.
  assert.equal(
    parsePackageOutput(
      "app_id[NuvioTV001] install failed[118, -11], reason: Author certificate not match :\n"
    ).code,
    "INSTALL_REFUSED_AUTHOR"
  );
  assert.equal(parsePackageOutput("install failed[118, -19]\n").code, "INSTALL_REFUSED_PLATFORM");
  assert.equal(parsePackageOutput("download failed[16]\n").code, "INSTALL_STAGING_FAILED");
  assert.equal(parsePackageOutput("check certificate error\n").code, "INSTALL_REFUSED_CERT");
  assert.equal(parsePackageOutput("install failed[1]\n").code, "INSTALL_FAILED");
  assert.equal(parsePackageOutput("").code, "INSTALL_FAILED");
});
