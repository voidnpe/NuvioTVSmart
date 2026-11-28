import assert from "node:assert/strict";
import test from "node:test";

const storageMap = new Map();
globalThis.localStorage = {
  get length() {
    return storageMap.size;
  },
  key: (index) => [...storageMap.keys()][index] ?? null,
  getItem: (key) => (storageMap.has(String(key)) ? storageMap.get(String(key)) : null),
  setItem: (key, value) => storageMap.set(String(key), String(value)),
  removeItem: (key) => storageMap.delete(String(key))
};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  navigator: { language: "en-US", languages: ["en-US"] }
};

const { snapshotLocalStorage, restoreLocalStorage } = await import("./tizenAppUpdateCarry.js");

test("carried data restores every key the reinstalled app has not written", () => {
  storageMap.clear();
  localStorage.setItem("profile", "alice");
  localStorage.setItem("session", "token");
  const snapshot = snapshotLocalStorage();
  storageMap.clear();
  localStorage.setItem("profile", "written-after-reinstall");
  assert.equal(restoreLocalStorage(snapshot), 1);
  assert.equal(localStorage.getItem("profile"), "written-after-reinstall");
  assert.equal(localStorage.getItem("session"), "token");
  assert.equal(restoreLocalStorage("not json"), 0);
  assert.equal(restoreLocalStorage(JSON.stringify({ version: 2, entries: [] })), 0);
});

test("the outcome is only asked for after a hand-off or on an install's first start", async () => {
  const { takeSelfUpdateOutcome, UPDATE_PENDING_TAG_KEY, UPDATE_INSTALL_SEEN_KEY } =
    await import("./tizenAppUpdateBoot.js");
  const values = new Map();
  const store = {
    get: (key, fallback) => (values.has(key) ? values.get(key) : fallback),
    set: (key, value) => values.set(key, value),
    remove: (key) => values.delete(key)
  };
  const asked = [];
  const appUpdate = {
    isEnabled: () => true,
    takeCarry: async () => {
      asked.push("carry");
      return snapshotCarry;
    },
    takeResult: async () => {
      asked.push("result");
      return { tag: "1.6.0", ok: true, code: null };
    }
  };
  storageMap.clear();
  let snapshotCarry = null;
  await takeSelfUpdateOutcome({ appUpdate, store });
  assert.deepEqual(asked, ["carry", "result"], "first start of this install");
  assert.equal(store.get(UPDATE_INSTALL_SEEN_KEY, false), true);
  asked.length = 0;
  assert.equal(await takeSelfUpdateOutcome({ appUpdate, store }), null);
  assert.deepEqual(asked, []);

  store.set(UPDATE_PENDING_TAG_KEY, "1.6.0");
  assert.deepEqual(await takeSelfUpdateOutcome({ appUpdate, store }), {
    tag: "1.6.0",
    ok: true,
    code: null
  });
  assert.equal(store.get(UPDATE_PENDING_TAG_KEY, null), null);

  // After the reinstall the app's data is gone; the carried data comes back first.
  localStorage.setItem("session", "token");
  snapshotCarry = snapshotLocalStorage();
  storageMap.clear();
  values.clear();
  asked.length = 0;
  await takeSelfUpdateOutcome({ appUpdate, store });
  assert.deepEqual(asked, ["carry", "result"]);
  assert.equal(localStorage.getItem("session"), "token");
});
