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
const { createStreamScreenMethods10 } = await import("./streamScreenMethods-10-play-stream.js");

const {
  Router,
  PlayerSettingsStore,
  StreamPreferencesStore,
  addonRepository,
  streamRepository,
  PluginManager
} = internals;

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
  stub(streamRepository, "fetchInlineStreamsFromMeta", async () => []);
  // Installed plugin scrapers, which get their source chips before the search.
  const getters = { pluginsEnabled: Boolean(stubs.scrapers), groupStreamsByRepository: true };
  for (const [key, value] of Object.entries(getters)) {
    const descriptor = Object.getOwnPropertyDescriptor(PluginManager, key);
    Object.defineProperty(PluginManager, key, { get: () => value, configurable: true });
    restore.push([PluginManager, key, descriptor, true]);
  }
  stub(PluginManager, "listRepositories", () => [{ id: "s4me", name: "S4Me", type: "NUVIO_JS" }]);
  stub(PluginManager, "listScrapers", () =>
    (stubs.scrapers || []).map((id) => ({
      id,
      name: id,
      repositoryId: "s4me",
      type: "NUVIO_JS",
      supportedTypes: ["series"]
    }))
  );
  streamRepository.streamSearchSessions.clear();
  return Promise.resolve()
    .then(run)
    .finally(() => {
      for (const [target, key, value, descriptor] of restore.reverse()) {
        if (descriptor) Object.defineProperty(target, key, value);
        else target[key] = value;
      }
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
    refreshSourceChipsOnly: () => true,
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

// A promise the test resolves to let a stubbed source answer.
function gate() {
  let open;
  const promise = new Promise((resolve) => (open = resolve));
  return { promise, open };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const lineOf = (screen) => (screen.bingeGroupMissingShown ? screen.bingeGroupMissingSource : null);

test("the list shows as soon as the remembered addon answers with nothing", async () => {
  const slow = gate();
  await withStubs(
    {
      saved: { bingeGroup: "group-a", addonName: "Remembered" },
      // Unlimited auto-play timeout: the search settles only when all answered.
      settings: { streamAutoPlayMode: "FIRST_STREAM", streamAutoPlayTimeoutSeconds: 2147483647 },
      addons: [
        { id: "r", displayName: "Remembered", baseUrl: "https://remembered.example.test" },
        { id: "s", displayName: "Slow", baseUrl: "https://slow.example.test" }
      ],
      getStreamsFromAddon: async (baseUrl) => {
        if (baseUrl.includes("remembered")) return { status: "success", data: [] };
        await slow.promise;
        return { status: "success", data: [{ url: "https://example.test/slow" }] };
      }
    },
    async () => {
      const { screen, played } = createScreen();
      const loading = screen.loadStreams();
      await settle();
      assert.equal(screen.bingeGroupReuseUiActive, false, "the list shows");
      assert.equal(lineOf(screen), "Remembered");
      assert.deepEqual(played, [], "nothing plays before the search settles");
      slow.open();
      await loading;
      assert.equal(played.length, 1, "the normal rules still pick once all answered");
    }
  );
});

test("with repository grouping the remembered scraper, not a sibling, decides", async () => {
  const unity = gate();
  const late = gate();
  const group = "local-plugin-unity|1080p ita";
  await withStubs(
    {
      saved: { bingeGroup: group, addonName: "S4Me" },
      settings: { streamAutoPlayTimeoutSeconds: 0 },
      scrapers: ["world", "unity"],
      getPluginStreams: async (_type, _id, options) => {
        options.onPluginGroup({
          sourceProviderId: "s4me",
          addonName: "S4Me",
          streams: [{ url: "https://example.test/world", addonName: "S4Me" }]
        });
        options.onPluginSettled("world");
        await unity.promise;
        options.onPluginSettled("unity");
        await late.promise;
        options.onPluginGroup({
          sourceProviderId: "s4me",
          addonName: "S4Me",
          streams: [
            {
              url: "https://example.test/unity",
              addonName: "S4Me",
              behaviorHints: { bingeGroup: group }
            }
          ]
        });
        return [];
      }
    },
    async () => {
      const { screen, played } = createScreen();
      const loading = screen.loadStreams();
      await settle();
      assert.equal(screen.streams.length, 1, "the sibling's stream is listed");
      assert.equal(screen.bingeGroupReuseUiActive, true, "still waiting for AnimeUnity");
      unity.open();
      await settle();
      assert.equal(screen.bingeGroupReuseUiActive, false);
      assert.equal(lineOf(screen), "S4Me");
      // A stream of the group arriving later does not start while the list shows.
      late.open();
      await loading;
      assert.equal(screen.streams.length, 2);
      assert.deepEqual(played, []);
    }
  );
});

test("a remembered source that is gone or unnamed does not hold the list for 20 s", async () => {
  const addons = [{ id: "a", displayName: "Other", baseUrl: "https://other.example.test" }];
  const slow = gate();
  const getStreamsFromAddon = async () => {
    await slow.promise;
    return { status: "success", data: [] };
  };
  await withStubs(
    {
      // Uninstalled since: there is no chip for it once sources report.
      saved: { bingeGroup: "group-a", addonName: "Removed" },
      addons,
      scrapers: ["world"],
      getStreamsFromAddon,
      getPluginStreams: async (_type, _id, options) => {
        options.onPluginSettled("world");
        return [];
      }
    },
    async () => {
      const { screen } = createScreen();
      const loading = screen.loadStreams();
      await settle();
      assert.equal(lineOf(screen), "Removed");
      slow.open();
      await loading;
    }
  );
  const pending = gate();
  await withStubs(
    {
      // Saved before the source name was kept: Android's auto-play timeout decides.
      saved: { bingeGroup: "group-a" },
      settings: { streamAutoPlayTimeoutSeconds: 0 },
      addons,
      getStreamsFromAddon: async () => {
        await pending.promise;
        return { status: "success", data: [{ url: "https://example.test/other" }] };
      }
    },
    async () => {
      const { screen } = createScreen();
      // The instant auto-play timeout has elapsed; the addon is still answering.
      screen.autoPlaySelectionReady = true;
      const loading = screen.loadStreams();
      await settle();
      assert.equal(screen.bingeGroupReuseUiActive, false);
      assert.equal(lineOf(screen), "");
      pending.open();
      await loading;
    }
  );
});

test("after the line shows, a key press stops auto-play while the user browses", () => {
  const { onKeyDown } = createStreamScreenMethods10();
  const browsing = { bingeGroupMissingShown: true, autoPlayAttempted: false };
  onKeyDown.call(browsing, { keyCode: 403 });
  assert.equal(browsing.autoPlayAttempted, true);
  const waiting = { bingeGroupMissingShown: false, autoPlayAttempted: false };
  onKeyDown.call(waiting, { keyCode: 403 });
  assert.equal(waiting.autoPlayAttempted, false);
});
