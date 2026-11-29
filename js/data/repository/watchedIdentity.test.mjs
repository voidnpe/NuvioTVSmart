import assert from "node:assert/strict";
import test from "node:test";

// Counts the expressions built while identities are computed.
const NativeRegExp = globalThis.RegExp;
let built = 0;
globalThis.RegExp = new Proxy(NativeRegExp, {
  construct(target, args) {
    built += 1;
    return new target(...args);
  }
});
const { watchedItemIdentityValues, watchedItemsShareIdentity } =
  await import("./watchedIdentity.js");

test("an item's identities keep every id, prefixed once and in both cases", () => {
  const values = watchedItemIdentityValues({
    contentId: "tt0903747",
    imdbId: "imdb:tt0903747",
    tmdbId: "TMDB:1396",
    traktId: 1388,
    ids: { tvdb: "tvdb:81189", slug: "Breaking-Bad" }
  });
  assert.deepEqual(
    [...values].sort(),
    ["Breaking-Bad", "breaking-bad", "tmdb:1396", "trakt:1388", "tt0903747", "tvdb:81189"].sort()
  );
  assert.ok(watchedItemsShareIdentity({ tmdbId: 1396 }, { ids: { tmdb: "tmdb:1396" } }));
});

test("the prefix expressions are built once, not for every item", () => {
  built = 0;
  for (let index = 0; index < 500; index += 1) {
    watchedItemIdentityValues({
      id: `tt${index}`,
      tmdbId: index,
      traktId: index,
      tvdbId: index,
      mdblistId: index
    });
  }
  // Home runs this for every watched and catalog item on each load.
  assert.ok(built <= 4, `${built} expressions built for 500 items`);
});
