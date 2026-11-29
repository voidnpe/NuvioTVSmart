import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildHomeCatalogSnapshotKey,
  compactHomeCatalogRows,
  HomeCatalogSnapshotStore,
  isHomeCatalogSnapshotFresh,
  scheduleHomeCatalogSnapshotWrite
} from "./homeCatalogSnapshotStore.js";

const descriptors = [
  {
    addonBaseUrl: "https://a.example/",
    addonId: "a",
    type: "movie",
    catalogId: "top"
  },
  {
    addonBaseUrl: "https://b.example/",
    addonId: "b",
    type: "series",
    catalogId: "new"
  }
];

test("snapshot key is stable for the same profile, addons and Home order", () => {
  const prefs = { order: ["a:movie:top"], disabled: [], customTitles: {} };
  const first = buildHomeCatalogSnapshotKey({
    profileId: "2",
    addonDescriptors: descriptors,
    homeCatalogPrefs: prefs
  });
  const second = buildHomeCatalogSnapshotKey({
    profileId: "2",
    addonDescriptors: [...descriptors].reverse(),
    homeCatalogPrefs: { ...prefs, order: [...prefs.order] }
  });
  assert.equal(first, second);
  assert.match(first, /^2:/);
});

test("snapshot key changes when the profile or addons change", () => {
  const prefs = { order: ["a:movie:top"], disabled: [], customTitles: {} };
  const base = buildHomeCatalogSnapshotKey({
    profileId: "2",
    addonDescriptors: descriptors,
    homeCatalogPrefs: prefs
  });
  assert.notEqual(
    base,
    buildHomeCatalogSnapshotKey({
      profileId: "3",
      addonDescriptors: descriptors,
      homeCatalogPrefs: prefs
    })
  );
  assert.notEqual(
    base,
    buildHomeCatalogSnapshotKey({
      profileId: "2",
      addonDescriptors: descriptors.slice(0, 1),
      homeCatalogPrefs: prefs
    })
  );
});

test("row order and visibility keep the cached rows, titles do not", () => {
  const prefs = { order: ["a:movie:top"], disabled: [], customTitles: {} };
  const base = buildHomeCatalogSnapshotKey({
    profileId: "2",
    addonDescriptors: descriptors,
    homeCatalogPrefs: prefs
  });
  assert.equal(
    base,
    buildHomeCatalogSnapshotKey({
      profileId: "2",
      addonDescriptors: descriptors,
      homeCatalogPrefs: {
        order: ["b:series:new", "a:movie:top"],
        disabled: ["a:movie:top"],
        customTitles: {}
      }
    }),
    "order and visibility are applied at paint time"
  );
  assert.notEqual(
    base,
    buildHomeCatalogSnapshotKey({
      profileId: "2",
      addonDescriptors: descriptors,
      homeCatalogPrefs: {
        ...prefs,
        customTitles: { "a:movie:top": "My row" }
      }
    }),
    "the stored row name carries the custom title"
  );
});

function row(key, itemCount = 2) {
  return {
    addonId: "a",
    addonName: "A",
    addonBaseUrl: "https://a.example/",
    catalogId: "top",
    catalogName: "Top",
    apiType: "movie",
    type: "series",
    skipStep: 20,
    homeCatalogKey: key,
    homeCatalogDisableKey: key,
    loadingItems: [{ id: "loading" }],
    result: {
      status: "success",
      data: {
        items: Array.from({ length: itemCount }, (_, index) => ({
          id: `tt${index}`,
          name: `Title ${index}`,
          poster: `https://image.tmdb.org/t/p/w500/${index}.jpg`
        }))
      }
    }
  };
}

test("only successful catalog rows are written, with bounded items and no loading rows", () => {
  const collection = { rowKind: "collection", homeCatalogKey: "collection:1" };
  const failed = { ...row("failed"), result: { status: "error" } };
  const compact = compactHomeCatalogRows([
    collection,
    failed,
    row("a:movie:top", 200),
    { ...row("empty"), result: { status: "success", data: { items: [] } } }
  ]);
  assert.equal(compact.length, 1);
  assert.equal(compact[0].homeCatalogKey, "a:movie:top");
  assert.equal(compact[0].loadingItems, null);
  assert.equal(compact[0].type, "series", "the row type drives its title suffix and cache key");
  assert.equal(compact[0].skipStep, 20);
  assert.equal(compact[0].result.data.items.length, 60);
  assert.equal(compact[0].result.data.items[0].poster, "https://image.tmdb.org/t/p/w500/0.jpg");
});

test("snapshot freshness rejects another version, missing rows and expired records", () => {
  const now = 1_000_000_000;
  const fresh = { version: 3, savedAt: now - 1000, rows: [row("a")] };
  assert.equal(isHomeCatalogSnapshotFresh(fresh, now), true);
  assert.equal(isHomeCatalogSnapshotFresh({ ...fresh, version: 1 }, now), false);
  assert.equal(isHomeCatalogSnapshotFresh({ ...fresh, rows: null }, now), false);
  assert.equal(
    isHomeCatalogSnapshotFresh({ ...fresh, savedAt: now - 13 * 60 * 60 * 1000 }, now),
    false
  );
});

function installFakeIndexedDb() {
  const records = new Map();
  const request = (run) => {
    const result = {};
    queueMicrotask(() => {
      result.result = run();
      result.onsuccess?.();
    });
    return result;
  };
  const store = {
    put: (record) => {
      records.set(record.key, record);
      return {};
    },
    get: (key) => request(() => records.get(key)),
    delete: (key) => {
      records.delete(key);
      return {};
    },
    clear: () => {
      records.clear();
      return {};
    },
    getAll: () => request(() => [...records.values()]),
    getAllKeys: () => request(() => [...records.keys()])
  };
  const database = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => {},
    transaction: () => {
      const transaction = { objectStore: () => store };
      queueMicrotask(() => transaction.oncomplete?.());
      return transaction;
    }
  };
  globalThis.indexedDB = {
    open: () => {
      const result = {};
      queueMicrotask(() => {
        result.result = database;
        result.onupgradeneeded?.();
        result.onsuccess?.();
      });
      return result;
    }
  };
  return records;
}

test("snapshot store round-trips, expires and clears by profile", async () => {
  const records = installFakeIndexedDb();
  try {
    const key = buildHomeCatalogSnapshotKey({
      profileId: "2",
      addonDescriptors: descriptors,
      homeCatalogPrefs: { order: [], disabled: [], customTitles: {} }
    });
    await HomeCatalogSnapshotStore.clearAll();
    assert.equal(await HomeCatalogSnapshotStore.read({ key }), null);

    assert.equal(await HomeCatalogSnapshotStore.write({ key, rows: [row("a:movie:top")] }), true);
    const stored = await HomeCatalogSnapshotStore.read({ key });
    assert.equal(stored.length, 1);
    assert.equal(stored[0].result.data.items.length, 2);

    const record = records.get(key);
    record.savedAt = Date.now() - 13 * 60 * 60 * 1000;
    records.set(key, record);
    assert.equal(await HomeCatalogSnapshotStore.read({ key }), null);

    await HomeCatalogSnapshotStore.write({ key, rows: [row("a:movie:top")] });
    assert.equal(await HomeCatalogSnapshotStore.clearProfile("2"), true);
    assert.equal(await HomeCatalogSnapshotStore.read({ key }), null);
  } finally {
    delete globalThis.indexedDB;
  }
});

test("the snapshot is written once remote input has been quiet, with the rows of that moment", () => {
  let clock = 0;
  let lastInput = 0;
  const timers = [];
  const writes = [];
  let rows = ["first"];
  scheduleHomeCatalogSnapshotWrite({
    key: "k",
    getRows: () => rows,
    lastInputAt: () => lastInput,
    now: () => clock,
    setTimer: (callback, ms) => timers.push({ at: clock + ms, callback }),
    clearTimer: () => {},
    write: (options) => writes.push(options)
  });
  const runNext = () => {
    const timer = timers.shift();
    clock = timer.at;
    timer.callback();
  };
  // The viewer presses a key just before the delay ends: wait until quiet.
  lastInput = 2900;
  runNext();
  assert.equal(writes.length, 0);
  rows = ["later"];
  runNext();
  assert.deepEqual(writes, [{ key: "k", rows: ["later"] }]);
  assert.ok(clock >= 2900 + 1500);

  // A newer Home load drops the pending write; cancelling stops it too.
  const cancel = scheduleHomeCatalogSnapshotWrite({
    key: "k",
    getRows: () => rows,
    isCurrent: () => false,
    now: () => clock,
    setTimer: (callback, ms) => timers.push({ at: clock + ms, callback }),
    write: (options) => writes.push(options)
  });
  runNext();
  assert.equal(writes.length, 1);
  assert.equal(typeof cancel, "function");
});

test("a compact row serializes each item once and keeps today's record", () => {
  let serialized = 0;
  const items = Array.from({ length: 150 }, (_, index) => ({
    id: `tt${index}`,
    name: `Title ${index}`,
    toJSON() {
      serialized += 1;
      return { id: this.id, name: this.name };
    }
  }));
  const data = { addonId: "a", items, hasMore: true, nextSkip: 100, note: undefined };
  const source = {
    homeCatalogKey: "a:movie:top",
    type: "movie",
    result: { status: "success", data }
  };
  const [compact] = compactHomeCatalogRows([source]);
  assert.equal(serialized, 60, "only the kept items are serialized, once each");

  // The record as it was built before: the whole data cloned, items replaced.
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const expected = {
    ...clone({ homeCatalogKey: "a:movie:top", type: "movie" }),
    result: { status: "success", data: { ...clone(data), items: clone(items.slice(0, 60)) } },
    loadingItems: null
  };
  assert.equal(JSON.stringify(compact), JSON.stringify(expected), "same record, same key order");
});
