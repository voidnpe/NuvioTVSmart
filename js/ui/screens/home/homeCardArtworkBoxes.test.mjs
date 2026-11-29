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

// Card-sized posters must not reach a box wider than a poster card, and a
// backdrop or still standing in for a poster keeps its size.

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

function imageSource(markup, className) {
  const tag = new RegExp(`<img class="${className}[ "][^>]*>`).exec(markup)?.[0] || "";
  return /\sdata-src="([^"]*)"/.exec(tag)?.[1] || /\ssrc="([^"]*)"/.exec(tag)?.[1];
}

test("no Continue Watching style gets a source smaller than its box", async () => {
  await onTizenTv(() => {
    const render = (art, cardStyle) =>
      imageSource(
        renderContinueWatchingCard(
          { contentId: "tt1", title: "Film", contentType: "movie", ...art },
          0,
          { rowKey: "continue_watching", navIndex: 0, posterSettings: {}, cardStyle }
        ),
        "home-continue-bg"
      );
    const tmdb = (size, name) => `https://image.tmdb.org/t/p/${size}/${name}.jpg`;
    const still = tmdb("w500", "still");
    const nextStill = tmdb("w780", "next");
    const episode = {
      contentType: "series",
      videoId: "tt1:1:2",
      season: 1,
      episode: 2,
      episodeThumbnail: still,
      poster: tmdb("w500", "poster")
    };

    // Wide cards are up to about 520 px wide: episode stills, posters and
    // backdrops keep the size they had before card-sized posters.
    assert.equal(render(episode, "wide"), still);
    assert.equal(render({ ...episode, isNextUp: true, thumbnail: nextStill }, "wide"), nextStill);
    assert.equal(render({ poster: tmdb("w500", "poster") }, "wide"), tmdb("w500", "poster"));
    assert.equal(render({ poster: tmdb("original", "poster") }, "wide"), tmdb("w500", "poster"));
    assert.equal(render({ backdrop: tmdb("w780", "backdrop") }, "wide"), tmdb("w780", "backdrop"));

    // The poster style is a poster card: only a real poster takes w342. A
    // backdrop standing in for it is cropped from 16:9 and keeps its size.
    assert.equal(render({ poster: tmdb("w500", "poster") }, "poster"), tmdb("w342", "poster"));
    assert.equal(
      render({ backdrop: tmdb("w780", "backdrop") }, "poster"),
      tmdb("w780", "backdrop")
    );

    // The landscape card (at most 558x315) takes w780 backdrops, keeps its
    // stills, and a poster standing in for a missing backdrop keeps w500.
    assert.equal(render({ backdrop: tmdb("w780", "backdrop") }, "card"), tmdb("w780", "backdrop"));
    assert.equal(render(episode, "card"), still);
    assert.equal(render({ poster: tmdb("w500", "poster") }, "card"), tmdb("w500", "poster"));
  });
});

test("a Home poster card without a poster keeps its backdrop's size", async () => {
  await onTizenTv(() => {
    const backdrop = "https://image.tmdb.org/t/p/w780/backdrop.jpg";
    const card = createPosterCardMarkup(
      { id: "tt1", type: "movie", name: "Film", backdrop },
      0,
      0,
      "movie",
      { homeCatalogKey: "row" },
      true,
      "modern",
      false,
      false,
      false,
      null,
      { customPosterUrlPattern: "", customPosterEnabledScreens: [] }
    );
    assert.equal(imageSource(card, "content-poster"), backdrop);
  });
});
