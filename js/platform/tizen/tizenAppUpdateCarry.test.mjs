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

function fakeSession() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value))
  };
}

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
  let session = fakeSession();
  await takeSelfUpdateOutcome({ appUpdate, store, session });
  assert.deepEqual(asked, ["carry", "result"], "first start of this install");
  assert.equal(store.get(UPDATE_INSTALL_SEEN_KEY, false), true);
  asked.length = 0;
  assert.equal(await takeSelfUpdateOutcome({ appUpdate, store, session }), null);
  assert.deepEqual(asked, []);

  store.set(UPDATE_PENDING_TAG_KEY, "1.6.0");
  assert.deepEqual(await takeSelfUpdateOutcome({ appUpdate, store, session }), {
    tag: "1.6.0",
    ok: true,
    code: null
  });
  assert.equal(store.get(UPDATE_PENDING_TAG_KEY, null), null);

  // After the reinstall the app's data is gone; the carried data comes back
  // first, and the page reloads so every module reads the restored storage.
  localStorage.setItem("session", "token");
  snapshotCarry = snapshotLocalStorage();
  storageMap.clear();
  values.clear();
  asked.length = 0;
  let reloads = 0;
  const reload = () => (reloads += 1);
  session = fakeSession();
  const stopped = takeSelfUpdateOutcome({ appUpdate, store, reload, session });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reloads, 1);
  assert.deepEqual(asked, ["carry"], "boot stops at the reload");
  assert.equal(localStorage.getItem("session"), "token");
  assert.equal(await Promise.race([stopped, "still waiting"]), "still waiting");
  // The reloaded page does not ask for the carry again and goes on.
  asked.length = 0;
  assert.equal((await takeSelfUpdateOutcome({ appUpdate, store, reload, session })).ok, true);
  assert.equal(reloads, 1);
  assert.deepEqual(asked, ["result"]);
  assert.equal(store.get(UPDATE_INSTALL_SEEN_KEY, false), true);
});

test("a restored key that the new version deletes at import reloads the page once", async () => {
  const { takeSelfUpdateOutcome, UPDATE_PENDING_TAG_KEY } = await import("./tizenAppUpdateBoot.js");
  storageMap.clear();
  localStorage.setItem("legacy_key", "old");
  localStorage.setItem(UPDATE_PENDING_TAG_KEY, '"1.6.0"');
  const carried = snapshotLocalStorage();
  const values = new Map();
  const store = {
    get: (key, fallback) => (values.has(key) ? values.get(key) : fallback),
    set: (key, value) => values.set(key, value),
    remove: (key) => values.delete(key)
  };
  // Even a service that gave the same carry again would not loop.
  const appUpdate = {
    isEnabled: () => true,
    takeCarry: async () => carried,
    takeResult: async () => null
  };
  const session = fakeSession();
  let reloads = 0;
  storageMap.clear();
  for (let load = 0; load < 5; load += 1) {
    // The new release removes the key when its modules load.
    localStorage.removeItem("legacy_key");
    values.set(UPDATE_PENDING_TAG_KEY, "1.6.0");
    const boot = takeSelfUpdateOutcome({ appUpdate, store, session, reload: () => (reloads += 1) });
    await Promise.race([boot, new Promise((resolve) => setImmediate(resolve))]);
  }
  assert.equal(reloads, 1);
});

test("a key over the storage quota is skipped and the others still come back", () => {
  const entries = [
    ["a", "1"],
    ["big", "x"],
    ["b", "2"]
  ];
  const set = new Map();
  const storage = {
    getItem: (key) => (set.has(key) ? set.get(key) : null),
    setItem: (key, value) => {
      if (key === "big") throw new DOMException("quota", "QuotaExceededError");
      set.set(key, value);
    }
  };
  assert.equal(restoreLocalStorage(JSON.stringify({ version: 1, entries }), storage), 2);
  assert.equal(set.get("b"), "2");
});

test("a service that does not answer is asked again on the next start", async () => {
  const { takeSelfUpdateOutcome, UPDATE_INSTALL_SEEN_KEY, FIRST_START_CARRY_WAIT_MS } =
    await import("./tizenAppUpdateBoot.js");
  const values = new Map();
  const store = {
    get: (key, fallback) => (values.has(key) ? values.get(key) : fallback),
    set: (key, value) => values.set(key, value),
    remove: (key) => values.delete(key)
  };
  const waits = [];
  let answers = false;
  const appUpdate = {
    isEnabled: () => true,
    takeCarry: async (options) => {
      waits.push(options.waitMs);
      if (!answers) throw new Error("Carry not answered in time");
      return null;
    },
    takeResult: async () => null
  };
  const session = fakeSession();
  storageMap.clear();
  localStorage.setItem("profile", "alice");
  await assert.rejects(takeSelfUpdateOutcome({ appUpdate, store, session }));
  assert.equal(store.get(UPDATE_INSTALL_SEEN_KEY, false), false);
  assert.deepEqual(waits, [FIRST_START_CARRY_WAIT_MS], "existing data, no handoff: a short wait");
  answers = true;
  assert.equal(await takeSelfUpdateOutcome({ appUpdate, store, session }), null);
  assert.equal(store.get(UPDATE_INSTALL_SEEN_KEY, false), true);

  // No data at all: maybe the reinstall, whose carry comes once only.
  values.clear();
  waits.length = 0;
  storageMap.clear();
  await takeSelfUpdateOutcome({ appUpdate, store, session });
  assert.deepEqual(waits, [undefined], "the full carry wait");
});

test("a fresh install does not report an earlier failed update of its package", async () => {
  const { takeSelfUpdateOutcome, UPDATE_PENDING_TAG_KEY } = await import("./tizenAppUpdateBoot.js");
  const values = new Map();
  const store = {
    get: (key, fallback) => (values.has(key) ? values.get(key) : fallback),
    set: (key, value) => values.set(key, value),
    remove: (key) => values.delete(key)
  };
  const failed = { tag: "1.6.0", ok: false, code: "DAMAGED_PACKAGE" };
  const appUpdate = {
    isEnabled: () => true,
    takeCarry: async () => null,
    takeResult: async () => failed
  };
  storageMap.clear();
  assert.equal(await takeSelfUpdateOutcome({ appUpdate, store, session: fakeSession() }), null);
  // After an update this app handed off, the failure is its own.
  values.clear();
  store.set(UPDATE_PENDING_TAG_KEY, "1.6.0");
  assert.deepEqual(
    await takeSelfUpdateOutcome({ appUpdate, store, session: fakeSession() }),
    failed
  );
});
