import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import JSZip from "jszip";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wgtZip = require(path.join(rootDir, "services", "tizen", "app-update", "wgt-zip.cjs"));

async function sampleArchive() {
  const zip = new JSZip();
  zip.file("config.xml", "<widget/>".repeat(40), { compression: "DEFLATE" });
  zip.file("icon.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]), { compression: "STORE" });
  zip.file("a/b.txt", "nested file", { compression: "DEFLATE" });
  return zip.generateAsync({ type: "nodebuffer" });
}

async function contents(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files).filter((name) => !zip.files[name].dir);
  const result = {};
  for (const name of names) result[name] = await zip.files[name].async("nodebuffer");
  return result;
}

test("round-trips a JSZip archive without recompressing", async () => {
  const source = await sampleArchive();
  const entries = wgtZip.readZip(source);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["config.xml", "icon.png", "a/", "a/b.txt"]
  );
  assert.deepEqual(
    entries.map((entry) => entry.directory),
    [false, false, true, false]
  );
  const rewritten = wgtZip.writeZip(entries);
  assert.deepEqual(await contents(rewritten), await contents(source));
  const again = wgtZip.readZip(rewritten);
  entries.forEach((entry, index) => {
    assert.equal(again[index].method, entry.method);
    assert.equal(again[index].externalAttributes, entry.externalAttributes);
    assert.ok(again[index].raw.equals(entry.raw), `${entry.name} raw bytes changed`);
  });
});

test("inflates deflated and stored entries", async () => {
  const entries = wgtZip.readZip(await sampleArchive());
  assert.equal(wgtZip.inflateEntry(entries[0]).toString("utf8"), "<widget/>".repeat(40));
  assert.deepEqual([...wgtZip.inflateEntry(entries[1])], [0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
});

test("adds stored entries", async () => {
  const entries = wgtZip.readZip(await sampleArchive());
  entries.push({ name: "author-signature.xml", data: Buffer.from("<Signature/>") });
  const files = await contents(wgtZip.writeZip(entries));
  assert.equal(files["author-signature.xml"].toString("utf8"), "<Signature/>");
  assert.equal(files["a/b.txt"].toString("utf8"), "nested file");
});

test("rejects zip64 and encrypted entries", async () => {
  const source = await sampleArchive();
  const encrypted = Buffer.from(source);
  // General purpose flag bit 0 of the first local header marks encryption.
  encrypted.writeUInt16LE(encrypted.readUInt16LE(6) | 1, 6);
  const centralStart = encrypted.readUInt32LE(encrypted.length - 22 + 16);
  encrypted.writeUInt16LE(encrypted.readUInt16LE(centralStart + 8) | 1, centralStart + 8);
  assert.throws(
    () => wgtZip.readZip(encrypted),
    (error) => error.code === "UNSUPPORTED_ZIP"
  );

  const zip64 = Buffer.from(source);
  zip64.writeUInt32LE(0xffffffff, zip64.length - 22 + 16);
  assert.throws(
    () => wgtZip.readZip(zip64),
    (error) => error.code === "UNSUPPORTED_ZIP"
  );
});

test("rejects data that is not a zip archive", () => {
  assert.throws(
    () => wgtZip.readZip(Buffer.from("not a zip archive at all")),
    (error) => error.code === "UNSUPPORTED_ZIP"
  );
});

test("crc32 matches zlib", () => {
  const sample = Buffer.from("The quick brown fox jumps over the lazy dog");
  assert.equal(wgtZip.crc32(sample), 0x414fa339);
  if (typeof zlib.crc32 === "function") {
    const data = Buffer.from("Nuvio".repeat(1000));
    assert.equal(wgtZip.crc32(data), zlib.crc32(data));
  }
});

function deflated(name, data, overrides = {}) {
  return {
    name,
    method: 8,
    raw: zlib.deflateRawSync(data),
    size: data.length,
    crc32: wgtZip.crc32(data),
    ...overrides
  };
}

const checkArchive = (buffer) =>
  new Promise((resolve) => wgtZip.checkArchive(buffer, (error) => resolve(error || null)));

test("checkArchive accepts an archive whose entries unpack as declared", async () => {
  assert.equal(await checkArchive(await sampleArchive()), null);
  const data = Buffer.from("x".repeat(5000));
  assert.equal(
    wgtZip.crc32(data.subarray(1000), wgtZip.crc32(data.subarray(0, 1000))),
    wgtZip.crc32(data)
  );
});

test("an entry that unpacks to more than it declares is refused without holding the output", async () => {
  const bomb = Buffer.alloc(32 * 1024 * 1024);
  const archive = wgtZip.writeZip([deflated("config.xml", bomb, { size: 10 })]);
  const before = process.memoryUsage().rss;
  const error = await checkArchive(archive);
  assert.match(error.message, /more than it declares/);
  assert.ok(process.memoryUsage().rss - before < 24 * 1024 * 1024);
  assert.throws(() => wgtZip.inflateEntry(wgtZip.readZip(archive)[0]));
});

test("an entry with a wrong CRC or size is damaged", async () => {
  const data = Buffer.from("<widget/>".repeat(20));
  const badCrc = wgtZip.writeZip([deflated("config.xml", data, { crc32: 1 })]);
  assert.match((await checkArchive(badCrc)).message, /damaged/);
  const short = wgtZip.writeZip([deflated("config.xml", data, { size: data.length + 1 })]);
  assert.match((await checkArchive(short)).message, /damaged/);
  const stored = wgtZip.writeZip([{ name: "a.txt", data }]);
  stored[stored.indexOf("<widget/>")] = 0x20;
  assert.match((await checkArchive(stored)).message, /damaged/);
});

test("duplicate, escaping and oversized entries are refused", () => {
  const data = Buffer.from("a");
  for (const names of [["config.xml", "config.xml"], ["../x"], ["/x"], ["a\\b"], ["a/../../b"]]) {
    const archive = wgtZip.writeZip(names.map((name) => ({ name, data })));
    assert.throws(() => wgtZip.readZip(archive), /unsafe/, names.join(","));
  }
  const huge = wgtZip.writeZip([deflated("big.bin", data, { size: 65 * 1024 * 1024 })]);
  assert.throws(() => wgtZip.readZip(huge), /too large/);
});

test("a local header whose name differs from the central directory is refused", () => {
  const archive = wgtZip.writeZip([{ name: "config.xml", data: Buffer.from("a") }]);
  archive.write("x", 30); // the local header's copy of the name
  assert.throws(() => wgtZip.readZip(archive), /two names/);
});
