import assert from "node:assert/strict";
import { test } from "node:test";

const storage = new Map();
globalThis.localStorage = {
  get length() {
    return storage.size;
  },
  key: (index) => [...storage.keys()][index],
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key)
};
globalThis.__NUVIO_ENV__ = { MDBLIST_CLIENT_ID: "fixture" };

const { LocalStore } = await import("../../core/storage/localStore.js");
const { MdbListAccount: account } = await import("./mdbListAccount.js");
const { MdbListTracking: tracking } = await import("./mdbListTracking.js");

const now = "2026-11-09T18:12:24.806Z";
LocalStore.set("mdbListAccounts", {
  1: {
    generation: "g",
    user: { id: 7 },
    tokens: { accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 3600000 }
  }
});
account.api = async (scope, path) => {
  account.check(scope);
  const empty = { headers: new Headers() };
  if (path === "/sync/last_activities")
    return {
      ...empty,
      payload: {
        server_time: now,
        watched_at: now,
        episode_watched_at: now,
        journal_at: now,
        paused_at: null,
        dropped_at: null
      }
    };
  if (path === "/sync/watched")
    return {
      ...empty,
      payload: {
        movies: [],
        shows: [],
        seasons: [],
        episodes: [],
        pagination: { limit: 1000, next_cursor: null }
      }
    };
  if (path === "/sync/playback") return { ...empty, payload: [] };
  if (path === "/sync/dropped") return { ...empty, payload: { shows: [] } };
  if (path === "/sync/seasons/dropped") return { ...empty, payload: { seasons: [] } };
  if (path === "/scrobble/start")
    return {
      ...empty,
      payload: { action: "start", progress: 12, movie: { ids: { imdb: "tt0000001" } } }
    };
  throw new Error(path);
};

test("a playback save that leaves the stored value unchanged does not fail", async () => {
  assert.equal(await tracking.refresh({ force: true, strict: true }), true);
  const context = {
    contentId: "tt0000001",
    contentType: "movie",
    imdbId: "tt0000001",
    progressPercent: 12
  };
  // "start" drops any earlier session of the title and records none, so the
  // playback rows are saved exactly as they were stored.
  await tracking.scrobble(account.scope(), "start", context);
  await tracking.scrobble(account.scope(), "start", context);
  assert.equal(tracking.getSnapshot().invalidated, false);
});
