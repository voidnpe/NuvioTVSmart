import assert from "node:assert/strict";
import test from "node:test";

globalThis.__NUVIO_ENV__ = { GITHUB_OWNER: "voidnpe", GITHUB_REPO: "NuvioTVSmart" };
const { getLatestAppUpdate } = await import("./appUpdateService.js");

test("the update check reads releases of GITHUB_OWNER/GITHUB_REPO", async () => {
  const urls = [];
  const update = await getLatestAppUpdate({
    currentVersion: "1.5.0",
    fetchImpl: async (url) => {
      urls.push(url);
      return { ok: true, json: async () => ({ tag_name: "1.5.100", name: "1.5.100", assets: [] }) };
    }
  });
  assert.deepEqual(urls, ["https://api.github.com/repos/voidnpe/NuvioTVSmart/releases/latest"]);
  assert.equal(update.tag, "1.5.100");
});
