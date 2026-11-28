import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(
  new URL(
    "../js/ui/screens/player/playerScreenMethods-07-build-subtitle-lookup-context.js",
    import.meta.url
  ),
  "utf8"
);

function normalizeImdbId(value) {
  const candidate = String(value || "")
    .trim()
    .split(":")[0];
  return /^tt\d+$/i.test(candidate) ? candidate : "";
}

function normalizeTmdbId(value) {
  const raw = String(value || "").trim();
  if (!raw || /^tt\d+$/i.test(raw)) return 0;
  const numeric = raw.replace(/^tmdb:/i, "").split(":")[0];
  return /^\d+$/.test(numeric) ? Number(numeric) : 0;
}

/** Runs fetchSkipIntervals for a route and returns what reached the repository. */
async function lookupFor(params, { cachedMeta = null } = {}) {
  const calls = [];
  const internals = {
    skipIntroRepository: {
      getSkipIntervals: async (...args) => {
        calls.push(args);
        return [];
      },
      getMovieSkipIntervals: async () => []
    },
    metaRepository: { getCachedMeta: () => cachedMeta },
    PlayerSettingsStore: { get: () => ({ skipIntroEnabled: true }) },
    normalizeItemType: (value) => String(value || "movie").toLowerCase(),
    isSeriesItemType: (value) => ["series", "tv"].includes(String(value || "").toLowerCase()),
    normalizePlayableImdbId: normalizeImdbId,
    normalizePlayableTmdbId: normalizeTmdbId,
    normalizePlayableTraktId: () => 0
  };
  const context = vm.createContext({
    internals,
    resolveStreamFilename: () => null,
    fetchMatroskaChapters: async () => [],
    isMatroskaSource: () => false,
    fetchMp4Chapters: async () => [],
    isMp4Source: () => false,
    chapterSkipIntervals: () => [],
    mergeSkipIntervals: (api) => api
  });
  const strip = (code) => code.replace(/^import .*$/gm, "").replace(/^export /gm, "");
  vm.runInContext(`${strip(source)}\nthis.methods = createPlayerScreenMethods07();`, context);
  const screen = {
    ...context.methods,
    params,
    getPlaybackCurrentSeconds: () => 0,
    getPlaybackDurationSeconds: () => 0,
    updateActiveSkipInterval() {}
  };
  await screen.fetchSkipIntervals();
  return calls;
}

test("a series with an IMDb id in the route is looked up as before", async () => {
  const calls = await lookupFor({
    itemType: "series",
    itemId: "tt0103369",
    videoId: "tt0103369:1:24",
    season: 1,
    episode: 24
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ["tt0103369", 1, 24]);
});

test("a series opened under a TMDB id is looked up with its TMDB id", async () => {
  const calls = await lookupFor({
    itemType: "series",
    itemId: "tmdb:3570",
    videoId: "tmdb:3570:1:24",
    tmdbId: 3570,
    season: 1,
    episode: 24
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "");
  assert.equal(calls[0][3].tmdbId, 3570);
  assert.equal(calls[0][3].contentId, "tmdb:3570");
});

test("a bare numeric addon id is not taken for a TMDB id", async () => {
  const calls = await lookupFor({
    itemType: "series",
    itemId: "12345",
    videoId: "12345:1:2",
    season: 1,
    episode: 2
  });
  assert.equal(calls[0][3].tmdbId, "");
});

test("the IMDb id of the cached meta is used when the route has none", async () => {
  const calls = await lookupFor(
    { itemType: "series", itemId: "tmdb:3570", videoId: "tmdb:3570:1:24", season: 1, episode: 24 },
    { cachedMeta: { imdb_id: "tt0103369" } }
  );
  assert.equal(calls[0][0], "tt0103369");
});

test("an anime series without a season is still looked up", async () => {
  const calls = await lookupFor({
    itemType: "series",
    itemId: "kitsu:41",
    videoId: "kitsu:41:5",
    episode: 5
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][3].videoId, "kitsu:41:5");
});
