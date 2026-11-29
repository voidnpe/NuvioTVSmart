import assert from "node:assert/strict";
import test from "node:test";

const storage = new Map([
  [
    "nuvioRuntimeEnvV1",
    JSON.stringify({
      NUVIO_SUPABASE_URL: "https://device.example.invalid",
      NUVIO_SUPABASE_ANON_KEY: "device-key",
      TRAKT_CLIENT_ID: "device-trakt",
      TRAKT_CLIENT_SECRET: "device-secret",
      TMDB_API_KEY: "device-tmdb",
      lowercase_key: "ignored",
      SPONSOR_NAMES: 42,
      MDBLIST_CLIENT_ID: ["device-mdblist"]
    })
  ]
]);
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null };
globalThis.__NUVIO_ENV__ = {
  NUVIO_SUPABASE_URL: "",
  NUVIO_SUPABASE_ANON_KEY: "",
  TRAKT_CLIENT_ID: "bundled-trakt",
  TRAKT_CLIENT_SECRET: "   "
};
const config = await import("./config.js");

test("settings the build left empty come from the device", () => {
  assert.equal(config.SUPABASE_URL, "https://device.example.invalid");
  assert.equal(config.SUPABASE_ANON_KEY, "device-key");
});

test("a value bundled at build time wins over the device, a blank one does not", () => {
  assert.equal(config.TRAKT_CLIENT_ID, "bundled-trakt");
  assert.equal(config.TRAKT_CLIENT_SECRET, "device-secret");
});

test("only upper-case string settings are read from the device", () => {
  assert.equal(config.TMDB_API_KEY, "device-tmdb");
  assert.equal(config.SPONSOR_NAMES, "ragmehos.");
  assert.equal(config.MDBLIST_CLIENT_ID, "");
});
