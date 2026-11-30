import assert from "node:assert/strict";
import { test } from "node:test";

// Home loaded its catalogs in fixed batches: the next batch left only when the
// slowest catalog of the previous one had answered. Now at most the same
// number are in flight and the next starts as soon as one finishes.

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { createHomeScreenMethods22 } = await import("./homeScreenMethods-22-pick-initial-hero.js");

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

test("a slow catalog does not hold back the catalogs after it", async () => {
  const descriptors = Array.from({ length: 6 }, (_, index) => ({
    addonId: "addon",
    addonBaseUrl: "http://192.0.2.1",
    type: "movie",
    catalogId: `c${index}`,
    catalogName: `C${index}`
  }));
  const answers = new Map(descriptors.map((descriptor) => [descriptor, deferred()]));
  const asked = [];
  const prefetchedResults = {
    get(descriptor) {
      asked.push(descriptor.catalogId);
      return answers.get(descriptor).promise;
    }
  };
  const screen = Object.assign(Object.create(createHomeScreenMethods22()), {
    getLoadingRowItemCount: () => 0,
    filterUnreleasedResult: (result) => result
  });
  const rowsSeen = [];
  const loading = screen.fetchCatalogRows(descriptors, {
    batchSize: 2,
    prefetchedResults,
    onRow: (row) => rowsSeen.push(row.catalogId)
  });
  const success = (id) => ({ status: "success", data: { items: [{ id }] } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(asked, ["c0", "c1"], "two in flight");
  for (const index of [1, 2, 3, 4, 5]) {
    answers.get(descriptors[index]).resolve(success(index));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.deepEqual(
    asked,
    ["c0", "c1", "c2", "c3", "c4", "c5"],
    "every later catalog started while c0 was still out"
  );
  assert.deepEqual(rowsSeen, ["c1", "c2", "c3", "c4", "c5"]);
  answers.get(descriptors[0]).resolve(success(0));
  const rows = await loading;
  assert.deepEqual(
    rows.map((row) => row.catalogId),
    ["c0", "c1", "c2", "c3", "c4", "c5"],
    "rows come back in their order"
  );
});
