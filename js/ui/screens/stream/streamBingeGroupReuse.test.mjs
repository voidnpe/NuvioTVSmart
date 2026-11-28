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
const classList = { add() {}, remove() {}, contains: () => false, toggle: () => false };
globalThis.HTMLElement = class HTMLElement {};
globalThis.HTMLImageElement = class HTMLImageElement {};
globalThis.document = {
  documentElement: { dir: "ltr", lang: "en", dataset: {}, style: { setProperty() {} }, classList },
  body: { classList },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {}
};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  navigator: { language: "en-US", languages: ["en-US"] }
};

const internals = await import("./streamScreen.js");
const { createStreamScreenMethods04 } = await import("./streamScreenMethods-04-load-streams.js");
const { createStreamScreenMethods05 } =
  await import("./streamScreenMethods-05-maybe-auto-resume-stream.js");

const { Router, PlayerSettingsStore, StreamPreferencesStore, addonRepository, streamRepository } =
  internals;

// Runs the real loadStreams and auto-play methods against the real stream
// repository; only the network layer (addon requests and plugin runs) is stubbed.
function withStubs(stubs, run) {
  const restore = [];
  const stub = (target, key, value) => {
    restore.push([target, key, target[key]]);
    target[key] = value;
  };
  stub(Router, "getCurrent", () => "stream");
  stub(PlayerSettingsStore, "get", () => ({
    ...PlayerSettingsStore.getDefaults(),
    streamAutoPlayMode: "MANUAL",
    streamAutoPlayPreferBingeGroupForNextEpisode: true,
    streamAutoPlayReuseBingeGroup: true,
    ...stubs.settings
  }));
  stub(StreamPreferencesStore, "getLatestForContent", () => stubs.saved);
  stub(addonRepository, "getInstalledAddons", async () => stubs.addons || []);
  stub(addonRepository, "getCachedInstalledAddons", () => stubs.addons || []);
  stub(addonRepository, "resolveResourceRequestType", (_addon, _resource, type) => type);
  stub(streamRepository, "getStreamsFromAddon", stubs.getStreamsFromAddon || (async () => ({})));
  stub(streamRepository, "getPluginStreams", stubs.getPluginStreams || (async () => []));
  streamRepository.streamSearchSessions.clear();
  return Promise.resolve()
    .then(run)
    .finally(() => {
      for (const [target, key, value] of restore.reverse()) target[key] = value;
      streamRepository.streamSearchSessions.clear();
    });
}

function createScreen() {
  const played = [];
  const screen = {
    ...createStreamScreenMethods04(),
    ...createStreamScreenMethods05(),
    params: { itemId: "tt1", videoId: "tt1:1:3", itemType: "series", season: 1, episode: 3 },
    streams: [],
    sourceChips: [],
    hasRenderedStreamRouteShell: true,
    bingeGroupReuseUiActive: true,
    autoPlaySelectionReady: false,
    applyAddonLogos: (streams) => streams,
    scheduleDebridPreparation() {},
    getPartySharedEntry: () => null,
    requestRender() {},
    playStream(id) {
      played.push(id);
    }
  };
  return { screen, played };
}

test("plugins start with the scraper of the remembered group, as on Android", async () => {
  let pluginOptions = null;
  await withStubs(
    {
      saved: { bingeGroup: "local-plugin-unity|1080p" },
      getPluginStreams: async (_type, _id, options) => {
        pluginOptions = options;
        return [];
      }
    },
    async () => {
      const { screen } = createScreen();
      await screen.loadStreams();
    }
  );
  assert.equal(pluginOptions?.priorityBingeGroup, "local-plugin-unity|1080p");
});

test("a stream of the remembered group no longer plays by itself once the list shows", async () => {
  const later = {
    url: "https://example.test/late",
    behaviorHints: { bingeGroup: "group-a" }
  };
  await withStubs(
    {
      saved: { bingeGroup: "group-a" },
      settings: { streamAutoPlayTimeoutSeconds: 0 },
      addons: [{ id: "slow", displayName: "Slow", baseUrl: "https://slow.example.test" }],
      getStreamsFromAddon: async () => ({ status: "success", data: [later] })
    },
    async () => {
      const behindOverlay = createScreen();
      await behindOverlay.screen.loadStreams();
      assert.equal(behindOverlay.played.length, 1, "behind the overlay it plays at once");
      const { screen, played } = createScreen();
      // The list is on screen (for example after the overlay gave up).
      screen.bingeGroupReuseUiActive = false;
      await screen.loadStreams();
      assert.equal(screen.streams.length, 1);
      assert.deepEqual(played, []);
    }
  );
});
