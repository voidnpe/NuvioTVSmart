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

const { readinessRows } = await import("./appUpdateReadinessDialog.js");

test("readiness rows show each state and the steps for Developer Mode", () => {
  const rows = readinessRows([
    { id: "developer-mode", ok: true },
    { id: "developer-ip", ok: false },
    { id: "sdbd", ok: null },
    { id: "identity", ok: true },
    { id: "identity-device", ok: null },
    { id: "identity-matches", ok: false }
  ]);
  assert.deepEqual(
    rows.map((row) => [row.id, row.state, row.textKey]),
    [
      ["developer-mode", "ok", "update_tizen_check_developer_mode_ok"],
      ["developer-ip", "failed", "update_tizen_check_developer_ip"],
      ["sdbd", "skipped", "update_tizen_check_skipped"],
      ["identity", "ok", "update_tizen_check_identity_ok"],
      ["identity-matches", "info", "update_tizen_check_identity_mismatch"]
    ]
  );
  assert.deepEqual(rows[1].notes, [
    "update_tizen_check_developer_steps",
    "update_tizen_check_developer_ip_note"
  ]);
});
