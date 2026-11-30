import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("./homeScreenMethods-20-mount.js", import.meta.url), "utf8");

function buildMount(repository) {
  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    internals: {
      Router: { getCurrent: () => "home" },
      watchedTitleStateRepository: repository,
      buildWatchedTitleIdSet: (items) => new Set(items.map((item) => item.id))
    },
    nextShuffleVisit: () => null
  });
  vm.runInContext(
    source.replace(/^import [^;]+;$/gm, "").replace(/^export /gm, "") +
      "\nglobalThis.api = createHomeScreenMethods20();",
    context
  );
  return context.api;
}

test("watched projections run one at a time, with one follow-up on the latest rows", async () => {
  const runs = [];
  const releases = [];
  const repository = {
    getTitleWatchedItems: (items, { baseWatchedItems }) => {
      runs.push(items.length);
      return new Promise((resolve) =>
        releases.push(() => resolve([...baseWatchedItems, { id: `m${items.length}` }]))
      );
    }
  };
  const screen = Object.assign(Object.create(buildMount(repository)), {
    homeLoadToken: 1,
    watchedItems: [{ id: "w" }],
    rows: [{ result: { data: { items: [{ id: "a" }] } } }],
    requestBackgroundRender() {}
  });
  const row = (count) => ({
    result: { data: { items: Array.from({ length: count }, (_, i) => ({ id: `i${i}` })) } }
  });

  const first = screen.refreshWatchedTitleState({ token: 1 });
  // Rows keep arriving while the first projection runs: each asks again.
  for (const count of [2, 3, 4, 5]) {
    screen.rows = [row(count)];
    void screen.refreshWatchedTitleState({ token: 1 });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runs, [1], "one projection at a time");
  releases.shift()();
  await Promise.race([first, new Promise((resolve) => setTimeout(resolve, 200))]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runs, [1, 5], "a single follow-up, on the rows of that moment");
  releases.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(screen.watchedItems.some((item) => item.id === "m5"));
  assert.equal(runs.length, 2);
});

test("a Home return with the same rows and watched items keeps the last projection", async () => {
  const runs = [];
  const repository = {
    getTitleWatchedItems: async (items, { baseWatchedItems }) => {
      runs.push(items.length);
      return [...baseWatchedItems, { id: `m${runs.length}` }];
    }
  };
  const items = [{ id: "a" }, { id: "b" }];
  const watched = () => [
    { id: "w", contentId: "w", contentType: "series", season: 1, episode: 2, watchedAt: 5 }
  ];
  const screen = Object.assign(Object.create(buildMount(repository)), {
    homeLoadToken: 1,
    watchedItems: watched(),
    rows: [{ result: { data: { items } } }],
    requestBackgroundRender() {}
  });
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.deepEqual(runs, [2]);

  // Back on Home: the store gives a new array with the same items.
  screen.watchedItems = watched();
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.deepEqual(runs, [2], "no second pass over the catalog");
  assert.ok(
    screen.watchedItems.some((item) => item.id === "m1"),
    "the last result stands"
  );

  // A newly watched episode, or a row with other titles, projects again.
  screen.watchedItems = [
    ...watched(),
    { id: "w", contentId: "w", season: 1, episode: 3, watchedAt: 9 }
  ];
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.deepEqual(runs, [2, 2]);
  screen.watchedItems = [
    ...watched(),
    { id: "w", contentId: "w", season: 1, episode: 3, watchedAt: 9 }
  ];
  screen.rows = [{ result: { data: { items: [...items] } } }];
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.deepEqual(runs, [2, 2], "a refreshed page with the same titles keeps it");
  screen.rows = [{ result: { data: { items: [...items, { id: "c" }] } } }];
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.deepEqual(runs, [2, 2, 3]);
});

test("a pass whose sources failed is not kept: the next request runs again", async () => {
  let runs = 0;
  const repository = {
    getTitleWatchedItems: async (items, { baseWatchedItems, report }) => {
      runs += 1;
      if (runs === 1 && report) report.complete = false;
      return baseWatchedItems;
    }
  };
  const screen = Object.assign(Object.create(buildMount(repository)), {
    homeLoadToken: 1,
    watchedItems: [{ id: "w", contentId: "w", watchedAt: 5 }],
    rows: [{ result: { data: { items: [{ id: "a", type: "series" }] } } }],
    requestBackgroundRender() {}
  });
  await screen.refreshWatchedTitleState({ token: 1 });
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.equal(runs, 2, "the degraded first pass was not reused");
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.equal(runs, 2, "the full second pass is");
});

test("a changed mode, add-on set or series identity projects again", async () => {
  let runs = 0;
  let mode = "local||a";
  const repository = {
    getProjectionInputsKey: () => mode,
    getTitleWatchedItems: async (items, { baseWatchedItems }) => {
      runs += 1;
      return baseWatchedItems;
    }
  };
  const series = { id: "s", type: "series", imdbId: "tt1" };
  const screen = Object.assign(Object.create(buildMount(repository)), {
    homeLoadToken: 1,
    watchedItems: [{ id: "w", contentId: "w", watchedAt: 5 }],
    rows: [{ result: { data: { items: [series] } } }],
    requestBackgroundRender() {}
  });
  await screen.refreshWatchedTitleState({ token: 1 });
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.equal(runs, 1, "same inputs: kept");

  mode = "trakt|trakt|a"; // signed in to Trakt in Settings
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.equal(runs, 2);
  mode = "trakt|trakt|a b"; // an add-on installed
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.equal(runs, 3);

  screen.rows = [{ result: { data: { items: [{ ...series, tmdbId: 7 }] } } }];
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.equal(runs, 4, "a series with a new id");
  screen.rows = [{ result: { data: { items: [{ ...series, tmdbId: 7, videos: [{}] }] } } }];
  await screen.refreshWatchedTitleState({ token: 1 });
  assert.equal(runs, 5, "a series with its own episode list");
});
