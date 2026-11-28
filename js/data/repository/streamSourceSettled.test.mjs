import assert from "node:assert/strict";
import test from "node:test";
import { StreamSearchSessionCache } from "./streamSearchSessionCache.js";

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
globalThis.window = { addEventListener() {}, removeEventListener() {} };

const { streamRepository } = await import("./streamRepository.js");
const { addonRepository } = await import("./addonRepository.js");

test("a late subscriber gets the settled sources after the chunks", async () => {
  const cache = new StreamSearchSessionCache();
  let finish;
  const key = { type: "series", videoId: "tt1:1:1" };
  const producer = ({ emitAddon, emitChunk, emitSourceSettled }) => {
    emitAddon({ name: "A" });
    emitChunk({ status: "success", data: [{ addonName: "A", streams: [{}] }] });
    emitSourceSettled({ addonName: "A" });
    return new Promise((resolve) => (finish = resolve));
  };
  const first = cache.observe(key, { producer });
  await Promise.resolve();
  await Promise.resolve();
  const events = [];
  const second = cache.observe(key, {
    producer,
    onAddon: () => events.push("addon"),
    onChunk: () => events.push("chunk"),
    onSourceSettled: (source) => events.push(`settled:${source.addonName}`)
  });
  assert.deepEqual(events, ["addon", "chunk", "settled:A"]);
  finish({ status: "success", data: [] });
  await Promise.all([first, second]);
});

test("every source reports when it has finished, also with nothing, after its chunk", async () => {
  const restore = [];
  const stub = (target, key, value) => {
    restore.push([target, key, target[key]]);
    target[key] = value;
  };
  const addons = [
    { id: "empty", displayName: "Empty", baseUrl: "https://empty.example.test" },
    { id: "failing", displayName: "Failing", baseUrl: "https://failing.example.test" }
  ];
  stub(addonRepository, "getInstalledAddons", async () => addons);
  stub(addonRepository, "resolveResourceRequestType", (_addon, _resource, type) => type);
  stub(streamRepository, "getStreamsFromAddon", async (baseUrl) =>
    baseUrl.includes("empty") ? { status: "success", data: [] } : { status: "error" }
  );
  stub(streamRepository, "fetchInlineStreamsFromMeta", async () => []);
  stub(streamRepository, "getPluginStreams", async (_type, _id, options) => {
    // Two scrapers of one repository: both groups carry the repository name.
    options.onPluginGroup({
      sourceProviderId: "repo",
      addonName: "Repo",
      streams: [{ url: "https://example.test/world", addonName: "Repo" }]
    });
    options.onPluginSettled("world");
    options.onPluginSettled("unity");
    return [];
  });
  const events = [];
  try {
    streamRepository.streamSearchSessions.clear();
    await streamRepository.getStreamsFromAllAddons("series", "tt1:1:1", {
      onChunk: (chunk) => events.push(`chunk:${chunk.data[0].addonName}`),
      onSourceSettled: (source) =>
        events.push(
          source.addonName
            ? `addon:${source.addonName}`
            : source.scraperId
              ? `scraper:${source.scraperId}`
              : "allPlugins"
        )
    });
  } finally {
    for (const [target, key, value] of restore.reverse()) target[key] = value;
    streamRepository.streamSearchSessions.clear();
  }
  assert.deepEqual(events.filter((event) => event.startsWith("addon:")).sort(), [
    "addon:Empty",
    "addon:Failing"
  ]);
  const plugins = events.filter((event) => !event.startsWith("addon:"));
  assert.deepEqual(plugins, ["chunk:Repo", "scraper:world", "scraper:unity", "allPlugins"]);
});
