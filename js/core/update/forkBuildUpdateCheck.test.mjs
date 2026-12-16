import test from "node:test";
import assert from "node:assert/strict";

// A build packaged with GITHUB_OWNER=voidnpe (local.properties) is a fork build.
globalThis.__NUVIO_ENV__ = { GITHUB_OWNER: "voidnpe" };
const { getLatestAppUpdate } = await import("./appUpdateService.js");

test("a fork build never takes a NuvioMedia release", async () => {
  let requests = 0;
  const fetchImpl = async () => {
    requests += 1;
    return { ok: true, json: async () => ({ tag_name: "99.0.0", assets: [] }) };
  };

  assert.equal(await getLatestAppUpdate({ currentVersion: "1.6.1", fetchImpl }), null);
  assert.equal(requests, 0);
});
