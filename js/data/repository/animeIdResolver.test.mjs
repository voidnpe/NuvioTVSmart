import assert from "node:assert/strict";
import { test } from "node:test";

globalThis.__NUVIO_ENV__ = { ...(globalThis.__NUVIO_ENV__ || {}), SIMKL_CLIENT_ID: "test-client" };

const { animeIdResolver } = await import("./animeIdResolver.js");

function jsonResponse(body) {
  return { ok: true, json: async () => body };
}

function mockFetch(t, handler) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return handler(String(url), calls.length);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return calls;
}

test("a failed Simkl lookup is asked again instead of hiding the anime ids", async (t) => {
  let online = false;
  const calls = mockFetch(t, (url) => {
    if (!online) {
      throw new Error("network down");
    }
    if (url.includes("/search/id")) {
      return jsonResponse([{ type: "anime", ids: { simkl: 101 } }]);
    }
    return jsonResponse({ ids: { mal: "530", anilist: "530", imdb: "tt9000001" } });
  });

  assert.equal(await animeIdResolver.resolveAnimeIds({ imdbId: "tt9000001", season: 1 }), null);
  online = true;
  const ids = await animeIdResolver.resolveAnimeIds({ imdbId: "tt9000001", season: 1 });
  assert.equal(ids?.mal, "530");
  assert.equal(calls.filter((url) => url.includes("/search/id")).length, 2);
});

test("a title Simkl does not know stays cached", async (t) => {
  const calls = mockFetch(t, () => jsonResponse([]));
  assert.equal(await animeIdResolver.resolveAnimeIds({ imdbId: "tt9000002", season: 1 }), null);
  assert.equal(await animeIdResolver.resolveAnimeIds({ imdbId: "tt9000002", season: 1 }), null);
  assert.equal(calls.length, 1);
});

test("a failed episode map is asked again instead of keeping the TVDB numbering", async (t) => {
  let online = false;
  mockFetch(t, () => {
    if (!online) {
      throw new Error("network down");
    }
    return jsonResponse([{ episode: 7, tvdb: { season: 2, episode: 3 } }]);
  });

  assert.equal(
    await animeIdResolver.resolveAnimeEpisode({ simklId: 202, season: 2, episode: 3 }),
    3
  );
  online = true;
  assert.equal(
    await animeIdResolver.resolveAnimeEpisode({ simklId: 202, season: 2, episode: 3 }),
    7
  );
});
