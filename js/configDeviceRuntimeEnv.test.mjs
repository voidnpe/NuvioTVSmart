import assert from "node:assert/strict";
import test from "node:test";

const storage = new Map([
  [
    "nuvioRuntimeEnvV1",
    JSON.stringify({
      NUVIO_SUPABASE_URL: "https://device.example.invalid",
      NUVIO_SUPABASE_ANON_KEY: "device-key",
      TRAKT_CLIENT_ID: "device-trakt",
      lowercase_key: "ignored",
      SPONSOR_NAMES: 42
    })
  ]
]);
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null };
globalThis.__NUVIO_ENV__ = {
  NUVIO_SUPABASE_URL: "",
  NUVIO_SUPABASE_ANON_KEY: "",
  TRAKT_CLIENT_ID: "bundled-trakt"
};
const config = await import("./config.js");

test("settings the build left empty come from the device", () => {
  assert.equal(config.SUPABASE_URL, "https://device.example.invalid");
  assert.equal(config.SUPABASE_ANON_KEY, "device-key");
});

test("a value bundled at build time wins over the device", () => {
  assert.equal(config.TRAKT_CLIENT_ID, "bundled-trakt");
});

test("only upper-case string settings are read from the device", () => {
  assert.equal(config.SPONSOR_NAMES, "ragmehos.");
});
