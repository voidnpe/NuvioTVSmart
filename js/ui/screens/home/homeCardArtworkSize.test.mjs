import assert from "node:assert/strict";
import test from "node:test";

const { Platform } = await import("../../../platform/index.js");
const { Router } = await import("../../navigation/routerState.js");
Router.getCurrent ??= () => "home";
const { resetPreferredTmdbCardPosterSizeForTests } =
  await import("../../../core/tmdb/tmdbImageUrl.js");
const { renderContinueWatchingCard } =
  await import("./homeScreenHelpers-12-build-hero-indicators.js");
const { createPosterCardMarkup } =
  await import("./homeScreenHelpers-15-create-poster-card-markup.js");

const BESTV2 = "https://image.tmdb.org/t/p/w600_and_h900_bestv2/poster.jpg";
const SETTINGS = { customPosterUrlPattern: "", customPosterEnabledScreens: [] };

// A Tizen TV without OffscreenCanvas (as under node): w342 card posters.
async function onTizenTv({ screenWidth = 1920, devicePixelRatio = 1 } = {}, run) {
  const previous = globalThis.__NUVIO_PLATFORM__;
  const saved = [globalThis.innerWidth, globalThis.screen, globalThis.devicePixelRatio];
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  globalThis.innerWidth = 1920;
  globalThis.screen = { width: screenWidth };
  globalThis.devicePixelRatio = devicePixelRatio;
  Platform.current = null;
  resetPreferredTmdbCardPosterSizeForTests();
  try {
    return await run();
  } finally {
    if (previous === undefined) delete globalThis.__NUVIO_PLATFORM__;
    else globalThis.__NUVIO_PLATFORM__ = previous;
    [globalThis.innerWidth, globalThis.screen, globalThis.devicePixelRatio] = saved;
    Platform.current = null;
    resetPreferredTmdbCardPosterSizeForTests();
  }
}

function imageSource(markup, className) {
  const tag = new RegExp(`<img class="${className}"[^>]*>`).exec(markup)?.[0] || "";
  return /\s(?:data-)?src="([^"]*)"/.exec(tag)?.[1];
}

function homeCard(item, landscape = false) {
  return createPosterCardMarkup(
    { id: "tt1", type: "movie", name: "Film", ...item },
    0,
    0,
    "movie",
    { homeCatalogKey: "row" },
    true,
    "modern",
    false,
    landscape,
    false,
    null,
    SETTINGS
  );
}

test("a Home poster card takes a card-sized poster on a 1080p TV", async () => {
  await onTizenTv({}, () => {
    assert.equal(
      imageSource(homeCard({ poster: BESTV2 }), "content-poster"),
      "https://image.tmdb.org/t/p/w342/poster.jpg"
    );
    assert.equal(
      imageSource(
        homeCard({ poster: "https://image.tmdb.org/t/p/w780/poster.jpg" }),
        "content-poster"
      ),
      "https://image.tmdb.org/t/p/w342/poster.jpg"
    );
  });
});

test("the pixel ratio is read on every call, not pinned by an early one", async () => {
  await onTizenTv({}, () => {
    homeCard({ poster: BESTV2 });
    globalThis.screen = { width: 3840 };
    globalThis.devicePixelRatio = 2;
    assert.equal(imageSource(homeCard({ poster: BESTV2 }), "content-poster"), BESTV2);
  });
});

test("an image drawn in a landscape shape keeps its original URL", async () => {
  await onTizenTv({}, () => {
    assert.equal(
      imageSource(homeCard({ poster: BESTV2 }, true), "content-poster"),
      BESTV2,
      "a landscape card falling back to the poster"
    );
    const backdrop = "https://image.tmdb.org/t/p/w780/backdrop.jpg";
    assert.equal(
      imageSource(homeCard({ background: backdrop }), "content-poster"),
      "https://image.tmdb.org/t/p/w1280/backdrop.jpg",
      "a backdrop standing in for a missing poster"
    );
    for (const cardStyle of ["card", "wide", "poster"]) {
      const card = renderContinueWatchingCard(
        { contentId: "tt1", contentType: "movie", title: "Film", poster: BESTV2 },
        0,
        { rowKey: "continue_watching", navIndex: 0, posterSettings: SETTINGS, cardStyle }
      );
      assert.equal(imageSource(card, "home-continue-bg"), BESTV2, cardStyle);
    }
  });
});
