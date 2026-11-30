import assert from "node:assert/strict";
import { test } from "node:test";

// Streams showed, and handed the player, the meta's original backdrop: a
// TMDB "original" (often 4K, 1.8 MB, decoded to 33 MB) fetched once for
// Streams and again in the player. It is TMDB's w1280 now, as on Details.

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { createStreamScreenMethods02 } =
  await import("./streamScreenMethods-02-measure-stream-virtual-rows.js");

const backdropOf = (params) => createStreamScreenMethods02().getBackdropUrl.call({ params });

test("a TMDB original backdrop is shown and passed on at w1280", () => {
  assert.equal(
    backdropOf({ backdrop: "https://image.tmdb.org/t/p/original/abc.jpg" }),
    "https://image.tmdb.org/t/p/w1280/abc.jpg"
  );
  assert.equal(
    backdropOf({ poster: "https://image.tmdb.org/t/p/original/poster.jpg" }),
    "https://image.tmdb.org/t/p/w1280/poster.jpg"
  );
});

test("other artwork is passed on byte for byte", () => {
  assert.equal(
    backdropOf({ backdrop: "https://example.org/fanart.jpg" }),
    "https://example.org/fanart.jpg"
  );
  assert.equal(backdropOf({}), "");
});
