import assert from "node:assert/strict";
import test from "node:test";

const storageMap = new Map();
globalThis.localStorage = {
  getItem: (key) => (storageMap.has(String(key)) ? storageMap.get(String(key)) : null),
  setItem: (key, value) => storageMap.set(String(key), String(value)),
  removeItem: (key) => storageMap.delete(String(key)),
  key: (index) => Array.from(storageMap.keys())[index] ?? null,
  get length() {
    return storageMap.size;
  }
};
globalThis.HTMLElement = class HTMLElement {};
globalThis.HTMLImageElement = class HTMLImageElement {};
globalThis.document = {
  documentElement: {
    dir: "ltr",
    lang: "en",
    dataset: {},
    style: { setProperty: () => {} },
    classList: { add() {}, remove() {}, contains: () => false, toggle: () => false }
  },
  body: { classList: { add() {}, remove() {}, contains: () => false, toggle: () => false } },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  removeEventListener: () => {}
};
globalThis.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  navigator: { language: "en-US", languages: ["en-US"] }
};

const { DebridSettingsStore } = await import("../../../data/local/debridSettingsStore.js");
const { flattenStreams } = await import("./streamScreenHelpers-02-flatten-streams.js");
const { prioritizeDirectDebridCandidates } =
  await import("../../../core/debrid/directDebridStreamPreparer.js");

// Torrent results without a URL: listing them asks whether debrid can resolve them.
const torrents = Array.from({ length: 30 }, (_, index) => ({
  name: `Torrent ${index}`,
  title: `Torrent ${index}`,
  infoHash: `${index}`.padStart(40, "a")
}));

function countReads(run) {
  const original = DebridSettingsStore.get;
  let reads = 0;
  DebridSettingsStore.get = function (...args) {
    reads += 1;
    return original.apply(this, args);
  };
  try {
    return { result: run(), reads };
  } finally {
    DebridSettingsStore.get = original;
  }
}

test("a chunk of streams reads the debrid settings once", () => {
  const baseline = flattenStreams({
    status: "success",
    data: [{ addonName: "Addon", streams: torrents }]
  });
  const { result, reads } = countReads(() =>
    flattenStreams({ status: "success", data: [{ addonName: "Addon", streams: torrents }] })
  );
  assert.equal(reads, 1);
  assert.deepEqual(
    result.map((stream) => stream.id),
    baseline.map((stream) => stream.id),
    "the same streams are listed"
  );
});

test("ranking instant-playback candidates uses the settings it is given", () => {
  const settings = DebridSettingsStore.get();
  const { reads } = countReads(() =>
    prioritizeDirectDebridCandidates(torrents, { limit: 3, settings })
  );
  assert.equal(reads, 0);
});
