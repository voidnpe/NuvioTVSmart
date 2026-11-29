import assert from "node:assert/strict";
import test from "node:test";

const { Platform } = await import("../../../platform/index.js");
const { resetPreferredTmdbCardPosterSizeForTests } =
  await import("../../../core/tmdb/tmdbImageUrl.js");
const { renderContinueWatchingCard } =
  await import("./homeScreenHelpers-12-build-hero-indicators.js");

// A 1080p Tizen TV: one device pixel per CSS pixel, so cards take card-sized art.
async function onTizenTv(run) {
  const previous = globalThis.__NUVIO_PLATFORM__;
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  Platform.current = null;
  resetPreferredTmdbCardPosterSizeForTests();
  try {
    return await run();
  } finally {
    if (previous === undefined) delete globalThis.__NUVIO_PLATFORM__;
    else globalThis.__NUVIO_PLATFORM__ = previous;
    Platform.current = null;
    resetPreferredTmdbCardPosterSizeForTests();
  }
}

function attribute(markup, className, name) {
  const tag = new RegExp(`<img class="${className}"[^>]*>`).exec(markup)?.[0] || "";
  return new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1];
}

test("a landscape Continue Watching card falls back to a backdrop, not a poster size", async () => {
  await onTizenTv(() => {
    const card = renderContinueWatchingCard(
      {
        contentId: "tt1",
        contentType: "movie",
        title: "Film",
        backdrop: "https://image.tmdb.org/t/p/w780/backdrop.jpg",
        poster: "https://image.tmdb.org/t/p/w500/poster.jpg"
      },
      0,
      { rowKey: "continue_watching", navIndex: 0, posterSettings: {}, cardStyle: "card" }
    );
    assert.equal(
      attribute(card, "home-continue-bg", "data-original-poster"),
      "https://image.tmdb.org/t/p/w1280/backdrop.jpg"
    );
  });
});
