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
  const tag = new RegExp(`<(?:img|article) class="${className}[ "][^>]*>`).exec(markup)?.[0] || "";
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
}

function imageSource(markup, className) {
  return attribute(markup, className, "data-src") || attribute(markup, className, "src");
}

function landscapeCard(item) {
  return createPosterCardMarkup(
    { id: "tt1", type: "series", name: "Show", ...item },
    0,
    0,
    "series",
    { homeCatalogKey: "row" },
    true,
    "modern",
    false,
    true,
    false,
    null,
    { customPosterUrlPattern: "", customPosterEnabledScreens: [] }
  );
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

test("a landscape card paints a card-sized backdrop, the hero keeps w1280", async () => {
  await onTizenTv(() => {
    const tmdb = landscapeCard({ background: "https://image.tmdb.org/t/p/original/backdrop.jpg" });
    assert.equal(
      imageSource(tmdb, "content-poster"),
      "https://image.tmdb.org/t/p/w780/backdrop.jpg"
    );
    assert.equal(
      attribute(tmdb, "home-content-card", "data-backdrop-src"),
      "https://image.tmdb.org/t/p/w1280/backdrop.jpg"
    );
    assert.equal(
      attribute(tmdb, "home-poster-expanded-backdrop", "data-src"),
      "https://image.tmdb.org/t/p/w1280/backdrop.jpg"
    );

    const fanart = "https://artworks.thetvdb.com/banners/fanart/original/81189-1.jpg";
    const thetvdb = landscapeCard({ background: fanart });
    assert.equal(imageSource(thetvdb, "content-poster"), fanart.replace(/\.jpg$/, "_t.jpg"));
    assert.equal(attribute(thetvdb, "content-poster", "data-original-poster"), fanart);
    assert.equal(attribute(thetvdb, "home-content-card", "data-backdrop-src"), fanart);

    const poster = "https://artworks.thetvdb.com/banners/posters/81189-10.jpg";
    assert.equal(
      imageSource(landscapeCard({ poster }), "content-poster"),
      poster,
      "a poster standing in for a missing backdrop keeps its full size"
    );
  });
});

test("a landscape Continue Watching card paints a card-sized backdrop", async () => {
  await onTizenTv(() => {
    const render = (art, cardStyle = "card") =>
      renderContinueWatchingCard(
        { contentId: "tt1", contentType: "movie", title: "Film", ...art },
        0,
        { rowKey: "continue_watching", navIndex: 0, posterSettings: {}, cardStyle }
      );
    const backdrop = "https://image.tmdb.org/t/p/original/backdrop.jpg";
    assert.equal(
      imageSource(render({ backdrop }), "home-continue-bg"),
      "https://image.tmdb.org/t/p/w780/backdrop.jpg"
    );
    const background = "https://artworks.thetvdb.com/banners/v4/series/81189/backgrounds/62d1b.jpg";
    const card = render({ backdrop: background });
    assert.equal(imageSource(card, "home-continue-bg"), background.replace(/\.jpg$/, "_t.jpg"));
    assert.equal(attribute(card, "home-continue-bg", "data-original-poster"), background);
    const poster = "https://image.tmdb.org/t/p/w500/poster.jpg";
    assert.equal(
      imageSource(render({ poster }, "poster"), "home-continue-bg"),
      "https://image.tmdb.org/t/p/w342/poster.jpg",
      "a poster-style card keeps the poster card size"
    );
  });
});

test("a browser keeps w1280 card backdrops", () => {
  const card = landscapeCard({ background: "https://image.tmdb.org/t/p/original/backdrop.jpg" });
  assert.equal(
    imageSource(card, "content-poster"),
    "https://image.tmdb.org/t/p/w1280/backdrop.jpg"
  );
});

function posterCard(item, { expanded = false } = {}) {
  return createPosterCardMarkup(
    { id: "tt1", type: "movie", name: "Film", ...item },
    0,
    0,
    "movie",
    { homeCatalogKey: "row" },
    true,
    "modern",
    expanded,
    false,
    false,
    null,
    { customPosterUrlPattern: "", customPosterEnabledScreens: [] }
  );
}

test("an expanded poster without a backdrop keeps the catalog's full poster", async () => {
  await onTizenTv(() => {
    // The expanded art (about 600 px wide) is drawn from data-backdrop-src.
    // Without a backdrop that is the catalog item's background, which the
    // catalog fills with the full poster, so the card-sized poster never
    // reaches it.
    const expandedArt = (card) => attribute(card, "home-content-card", "data-backdrop-src");
    const poster = "https://image.tmdb.org/t/p/w600_and_h900_bestv2/poster.jpg";
    const card = posterCard({ poster }, { expanded: true });
    assert.equal(
      imageSource(card, "content-poster"),
      "https://image.tmdb.org/t/p/w342/poster.jpg",
      "the card itself takes the card size"
    );
    assert.equal(expandedArt(card), poster);

    const thetvdb = "https://artworks.thetvdb.com/banners/posters/81189-10.jpg";
    const tvdbCard = posterCard({ poster: thetvdb }, { expanded: true });
    assert.equal(imageSource(tvdbCard, "content-poster"), thetvdb.replace(/\.jpg$/, "_t.jpg"));
    assert.equal(expandedArt(tvdbCard), thetvdb);

    const backdrop = "https://image.tmdb.org/t/p/original/backdrop.jpg";
    assert.equal(
      expandedArt(posterCard({ poster, backdrop }, { expanded: true })),
      "https://image.tmdb.org/t/p/w1280/backdrop.jpg",
      "with a backdrop the expanded art is the backdrop"
    );
  });
});
