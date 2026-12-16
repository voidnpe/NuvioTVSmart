import assert from "node:assert/strict";
import { test } from "node:test";

const storage = new Map();
const writes = [];
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => {
    writes.push(key);
    storage.set(key, String(value));
  },
  removeItem: (key) => storage.delete(key)
};
const { LocalStore } = await import("./localStore.js");
const { LocalStoreBackup } = await import("./localStoreBackup.js");

test("setting the stored value again writes nothing and keeps memoized reads valid", (t) => {
  const backups = t.mock.method(LocalStoreBackup, "scheduleSet", () => {});
  LocalStore.set("playerSettings", { volume: 3, subtitles: ["it", "en"] });
  const revision = LocalStore.revision("playerSettings");
  assert.deepEqual(writes, ["playerSettings"]);
  assert.equal(backups.mock.callCount(), 1);

  assert.equal(LocalStore.set("playerSettings", { volume: 3, subtitles: ["it", "en"] }), true);
  assert.deepEqual(writes, ["playerSettings"], "an identical value is not written again");
  assert.equal(LocalStore.revision("playerSettings"), revision);
  assert.equal(backups.mock.callCount(), 1, "nor backed up again");

  LocalStore.set("playerSettings", { volume: 4, subtitles: ["it", "en"] });
  assert.deepEqual(writes, ["playerSettings", "playerSettings"]);
  assert.ok(LocalStore.revision("playerSettings") > revision);
  assert.equal(backups.mock.callCount(), 2);
  assert.deepEqual(LocalStore.get("playerSettings"), { volume: 4, subtitles: ["it", "en"] });
});

test("a removed key is written again even with its old value", (t) => {
  t.mock.method(LocalStoreBackup, "scheduleSet", () => {});
  t.mock.method(LocalStoreBackup, "remove", () => {});
  writes.length = 0;
  LocalStore.set("pluginState", { enabled: true });
  LocalStore.remove("pluginState");
  LocalStore.set("pluginState", { enabled: true });
  assert.deepEqual(writes, ["pluginState", "pluginState"]);
  assert.deepEqual(LocalStore.get("pluginState"), { enabled: true });
});

test("set reports whether the value is stored", (t) => {
  t.mock.method(LocalStoreBackup, "scheduleSet", () => {});
  t.mock.method(console, "error", () => {});
  assert.equal(LocalStore.set("quota", { a: 1 }), true);
  const setItem = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  try {
    assert.equal(LocalStore.set("quota", { a: 2 }), false);
    assert.equal(LocalStore.set("quota", { a: 1 }), true, "already stored");
  } finally {
    globalThis.localStorage.setItem = setItem;
  }
});
