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
globalThis.__NUVIO_ENV__ = { ...(globalThis.__NUVIO_ENV__ || {}), SIMKL_CLIENT_ID: "test-client" };

const { skipIntroRepository } = await import("./skipIntroRepository.js");
const { AnimeSkipSettingsStore } = await import("../local/animeSkipSettingsStore.js");

const INTRO = { start_sec: 30, end_sec: 120 };
const ANISKIP = {
  found: true,
  results: [{ skipType: "ed", interval: { startTime: 1300, endTime: 1390 } }]
};

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/**
 * Routes IntroDB, Simkl, AniSkip and Anime-Skip; `aniskip` and `animeSkip` decide their answer
 * per call, and `simklUp` whether Simkl answers at all.
 */
function mockServices(
  t,
  { aniskip, animeSkip = null, simklUp = () => true, simklId = 7, simklIds = { mal: "530" } }
) {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  let now = originalNow();
  const calls = { aniskip: 0, animeSkip: 0 };
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes("introdb")) return jsonResponse({ intro: INTRO });
    if (target.includes("simkl") && !simklUp()) throw new Error("timeout");
    if (target.includes("anime-skip")) {
      calls.animeSkip += 1;
      return animeSkip(calls.animeSkip);
    }
    if (target.includes("/search/id"))
      return jsonResponse([{ type: "anime", ids: { simkl: simklId } }]);
    if (target.includes("/anime/episodes/")) return jsonResponse([]);
    if (target.includes("simkl")) return jsonResponse({ ids: simklIds });
    if (target.includes("aniskip")) {
      calls.aniskip += 1;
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

test("a Simkl failure is a failed lookup: retried soon, AniSkip asked again", async (t) => {
  let simklUp = false;
  const services = mockServices(t, {
    aniskip: () => jsonResponse(ANISKIP),
    simklUp: () => simklUp
  });

  const first = await skipIntroRepository.getSkipIntervals("tt9100004", 1, 24);
  assert.deepEqual(
    first.map((interval) => interval.type),
    ["intro"]
  );
  assert.equal(services.calls.aniskip, 0);

  simklUp = true;
  services.advanceMinutes(3);
  const second = await skipIntroRepository.getSkipIntervals("tt9100004", 1, 24);
  assert.deepEqual(
    second.map((interval) => interval.type),
    ["intro", "ed"]
  );
});

test("an Anime-Skip GraphQL error is a failed lookup, not a show it does not know", async (t) => {
  AnimeSkipSettingsStore.set({ enabled: true, clientId: "test" }, { silentCredentialSync: true });
  t.after(() =>
    AnimeSkipSettingsStore.set({ enabled: false, clientId: "" }, { silentCredentialSync: true })
  );
  const services = mockServices(t, {
    aniskip: () => jsonResponse({ found: false }, 404),
    simklId: 9,
    simklIds: { mal: "531", anilist: "531" },
    animeSkip: (call) =>
      call === 1
        ? jsonResponse({ errors: [{ message: "Invalid client id" }] })
        : jsonResponse({ data: { findShowsByExternalId: [] } })
  });

  await skipIntroRepository.getSkipIntervals("tt9100005", 1, 24);
  services.advanceMinutes(3);
  await skipIntroRepository.getSkipIntervals("tt9100005", 1, 24);
  assert.equal(services.calls.animeSkip, 2);
});
