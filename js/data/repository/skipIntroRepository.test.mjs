import assert from "node:assert/strict";
import { test } from "node:test";

if (!globalThis.localStorage) {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key)
  };
}
globalThis.__NUVIO_ENV__ = {
  ...(globalThis.__NUVIO_ENV__ || {}),
  SIMKL_CLIENT_ID: "test-client",
  TMDB_API_KEY: "test-key"
};

const { skipIntroRepository } = await import("./skipIntroRepository.js");

const INTRO = { start_sec: 30, end_sec: 120 };
const ANISKIP = {
  found: true,
  results: [{ skipType: "ed", interval: { startTime: 1300, endTime: 1390 } }]
};

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** Routes IntroDB, Simkl and AniSkip; `aniskip` decides the AniSkip answer per call. */
function mockServices(t, { aniskip, simklId = 7, simklIds = { mal: "530" } }) {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  let now = originalNow();
  const calls = { aniskip: 0, introdb: [], aniskipUrls: [] };
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes("themoviedb")) return jsonResponse({ imdb_id: "tt9100003" });
    if (target.includes("introdb")) {
      calls.introdb.push(target);
      return jsonResponse({ intro: INTRO });
    }
    if (target.includes("/search/id"))
      return jsonResponse([{ type: "anime", ids: { simkl: simklId } }]);
    if (target.includes("/anime/episodes/")) return jsonResponse([]);
    if (target.includes("simkl")) return jsonResponse({ ids: simklIds });
    if (target.includes("aniskip")) {
      calls.aniskip += 1;
      calls.aniskipUrls.push(target);
      return aniskip(calls.aniskip);
    }
    throw new Error(`unexpected request ${target}`);
  };
  Date.now = () => now;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  });
  return {
    calls,
    advanceMinutes(minutes) {
      now += minutes * 60 * 1000;
    }
  };
}

test("a provider that failed is asked again within minutes, not after half an hour", async (t) => {
  const services = mockServices(t, {
    aniskip: (call) => {
      if (call === 1) throw new Error("timeout");
      return jsonResponse(ANISKIP);
    }
  });

  const first = await skipIntroRepository.getSkipIntervals("tt9100001", 1, 24);
  assert.deepEqual(
    first.map((interval) => interval.type),
    ["intro"]
  );

  services.advanceMinutes(3);
  const second = await skipIntroRepository.getSkipIntervals("tt9100001", 1, 24);
  assert.deepEqual(
    second.map((interval) => interval.type),
    ["intro", "ed"]
  );
});

test("a complete answer stays cached, and a 404 counts as an answer", async (t) => {
  const services = mockServices(t, { aniskip: () => jsonResponse({ found: false }, 404) });

  await skipIntroRepository.getSkipIntervals("tt9100002", 1, 24);
  services.advanceMinutes(3);
  await skipIntroRepository.getSkipIntervals("tt9100002", 1, 24);
  assert.equal(services.calls.aniskip, 1);
});

test("a series opened under a TMDB id is looked up by the IMDb id TMDB knows", async (t) => {
  const services = mockServices(t, { aniskip: () => jsonResponse({ found: false }, 404) });

  const intervals = await skipIntroRepository.getSkipIntervals("", 1, 3, {
    contentId: "tmdb:4100",
    videoId: "tmdb:4100:1:3"
  });
  assert.deepEqual(
    intervals.map((interval) => interval.type),
    ["intro"]
  );
  assert.match(services.calls.introdb[0], /imdb_id=tt9100003&season=1&episode=3/);
});

test("an anime id is enough, with its own episode number and no season", async (t) => {
  const services = mockServices(t, {
    aniskip: () => jsonResponse(ANISKIP),
    simklId: 8,
    simklIds: { mal: "900" }
  });

  const intervals = await skipIntroRepository.getSkipIntervals("", null, 5, {
    contentId: "kitsu:41",
    videoId: "kitsu:41:5"
  });
  assert.deepEqual(
    intervals.map((interval) => interval.type),
    ["ed"]
  );
  assert.match(services.calls.aniskipUrls[0], /skip-times\/900\/5\?/);
  assert.equal(services.calls.introdb.length, 0);

  // Another show's episode 5 is not served from this one's cache entry.
  await skipIntroRepository.getSkipIntervals("", null, 5, {
    contentId: "kitsu:42",
    videoId: "kitsu:42:5"
  });
  assert.equal(services.calls.aniskip, 2);
});
