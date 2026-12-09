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
