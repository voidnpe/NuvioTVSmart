import assert from "node:assert/strict";
import test from "node:test";

const storage = new Map();
globalThis.localStorage = {
  get length() {
    return storage.size;
  },
  key: (index) => Array.from(storage.keys())[index] ?? null,
  getItem: (key) => (storage.has(String(key)) ? storage.get(String(key)) : null),
  setItem: (key, value) => storage.set(String(key), String(value)),
  removeItem: (key) => storage.delete(String(key)),
  clear: () => storage.clear()
};

const { ProfileSettingsSyncService } = await import("./profileSettingsSyncService.js");
const { FEATURE_ADAPTERS } =
  await import("./profileSettingsSyncServiceHelpers-04-feature-adapters.js");
const { buildComparableFeaturesFromLocal } =
  await import("./profileSettingsSyncServiceHelpers-05-supported-feature-names.js");
const { stableStringify } = await import("./profileSettingsSyncServiceHelpers-01-pull-rpc.js");

test("Home's input signature exports only the settings Home is built from, unchanged", () => {
  const all = buildComparableFeaturesFromLocal("1");
  const expected = stableStringify({
    theme: all.theme_settings,
    layout: all.layout_settings,
    experience: all.experience_settings,
    trailer: all.trailer_settings,
    tmdb: all.tmdb_settings,
    mdblist: all.mdblist_settings,
    trakt: all.trakt_settings,
    streamBadges: all.stream_badge_settings
  });
  const exported = [];
  const originals = {};
  Object.keys(FEATURE_ADAPTERS).forEach((name) => {
    originals[name] = FEATURE_ADAPTERS[name].export;
    FEATURE_ADAPTERS[name].export = (...args) => {
      exported.push(name);
      return originals[name](...args);
    };
  });
  try {
    assert.equal(ProfileSettingsSyncService.getHomeInputSignature("1"), expected);
    assert.deepEqual(exported.sort(), [
      "experience_settings",
      "layout_settings",
      "mdblist_settings",
      "stream_badge_settings",
      "theme_settings",
      "tmdb_settings",
      "trailer_settings",
      "trakt_settings"
    ]);
  } finally {
    Object.keys(originals).forEach((name) => (FEATURE_ADAPTERS[name].export = originals[name]));
  }
});
