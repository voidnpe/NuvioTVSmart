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
