import { test } from "node:test";
import assert from "node:assert/strict";

import { customPosterForItem, posterFallbackAttributes } from "./customPoster.js";

const SETTINGS = { customPosterUrlPattern: "", customPosterEnabledScreens: [] };

test("every screen gets the same bounded TMDB artwork as Home", () => {
  const item = customPosterForItem(
    {
      id: "tt1",
      poster: "https://image.tmdb.org/t/p/original/poster.jpg",
      backdrop: "https://image.tmdb.org/t/p/original/backdrop.jpg",
      landscapePoster: "https://image.tmdb.org/t/p/w780/landscape.jpg"
    },
    "library",
    "poster",
    SETTINGS
  );
  assert.equal(item.poster, "https://image.tmdb.org/t/p/w500/poster.jpg");
  assert.equal(item.backdrop, "https://image.tmdb.org/t/p/w1280/backdrop.jpg");
  assert.equal(item.landscapePoster, "https://image.tmdb.org/t/p/w1280/landscape.jpg");
});

test("non-TMDB and custom poster URLs are left byte-for-byte unchanged", () => {
  const item = customPosterForItem(
    {
      id: "tt1",
      poster: "https://addon.example/art/poster.webp?token=abc",
      background: "https://addon.example/art/backdrop.jpg"
    },
    "search",
    "poster",
    SETTINGS
  );
  assert.equal(item.poster, "https://addon.example/art/poster.webp?token=abc");
  assert.equal(item.background, "https://addon.example/art/backdrop.jpg");
});

test("the custom-poster fallback keeps the bounded TMDB size too", () => {
  const attributes = posterFallbackAttributes({
    rawPosterUrl: "https://image.tmdb.org/t/p/original/fallback.jpg"
  });
  assert.equal(attributes, ' data-original-poster="https://image.tmdb.org/t/p/w500/fallback.jpg"');
});

test("a TV asks a resizing poster service for card-sized artwork, nobody else does", async () => {
  const { Platform } = await import("../../platform/index.js");
  const settings = {
    customPosterUrlPattern:
      "https://easyposters.realbestia.com/key/poster/{imdb_id}.jpg?type={type}&shape={shape}",
    customPosterEnabledScreens: ["home"]
  };
  const poster = (pattern = settings.customPosterUrlPattern) =>
    customPosterForItem(
      { id: "tt1", type: "movie", poster: "https://addon.example/p.jpg" },
      "home",
      "poster",
      { ...settings, customPosterUrlPattern: pattern }
    ).poster;
  const plain = "https://easyposters.realbestia.com/key/poster/tt1.jpg?type=movie&shape=poster";
  assert.equal(poster(), plain, "a browser keeps the service's own size");

  const previous = globalThis.__NUVIO_PLATFORM__;
  globalThis.__NUVIO_PLATFORM__ = "tizen";
  Platform.current = null;
  try {
    assert.match(poster(), /^https:\/\/easyposters\.realbestia\.com\/.*&w=(342|500)$/);
    assert.equal(poster(`${settings.customPosterUrlPattern}&w=800`), `${plain}&w=800`);
    assert.match(
      customPosterForItem({ id: "tt1", poster: plain }, "home", "poster", SETTINGS).poster,
      /&w=(342|500)$/,
      "a poster the addon itself took from the service is sized too"
    );
    assert.equal(
      poster("https://other.example/{imdb_id}.jpg"),
      "https://other.example/tt1.jpg",
      "a service without a width parameter is left alone"
    );
  } finally {
    if (previous === undefined) delete globalThis.__NUVIO_PLATFORM__;
    else globalThis.__NUVIO_PLATFORM__ = previous;
    Platform.current = null;
  }
});

async function onTizenAtPixelRatioOne(run) {
  const { Platform } = await import("../../platform/index.js");
  const { resetPreferredTmdbCardPosterSizeForTests } = await import("../tmdb/tmdbImageUrl.js");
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

test("a TV poster card takes w342, a landscape card keeps a w500 poster", async () => {
  await onTizenAtPixelRatioOne(() => {
    const item = {
      id: "tt1",
      poster: "https://image.tmdb.org/t/p/w600_and_h900_bestv2/poster.jpg"
    };
    assert.equal(
      customPosterForItem(item, "home", "poster", SETTINGS).poster,
      "https://image.tmdb.org/t/p/w342/poster.jpg"
    );
    assert.equal(
      customPosterForItem(
        { ...item, poster: "https://image.tmdb.org/t/p/original/poster.jpg" },
        "home",
        "landscape",
        SETTINGS
      ).poster,
      "https://image.tmdb.org/t/p/w500/poster.jpg"
    );
    assert.equal(
      customPosterForItem(item, "home", "landscape", SETTINGS).poster,
      item.poster,
      "a landscape card leaves the add-on's own poster size alone"
    );
  });
});

const THETVDB_POSTERS = [
  "https://artworks.thetvdb.com/banners/v4/series/81189/posters/5f6e1a.jpg",
  "https://artworks.thetvdb.com/banners/posters/81189-10.jpg",
  "https://artworks.thetvdb.com/banners/series/81189/posters/62d1b.jpg",
  "https://artworks.thetvdb.com/banners/posters/5c3b1.jpg"
];

test("a TV poster card takes TheTVDB's thumbnail and keeps the full file as fallback", async () => {
  await onTizenAtPixelRatioOne(() => {
    for (const poster of THETVDB_POSTERS) {
      const item = customPosterForItem({ id: "tt1", poster }, "home", "poster", SETTINGS);
      assert.equal(item.poster, poster.replace(/\.jpg$/, "_t.jpg"));
      assert.equal(item.rawPosterUrl, poster);
      assert.equal(posterFallbackAttributes(item), ` data-original-poster="${poster}"`);
      assert.equal(
        customPosterForItem(item, "home", "poster", SETTINGS).poster,
        item.poster,
        "a thumbnail stays a thumbnail"
      );
      assert.equal(customPosterForItem(item, "home", "poster", SETTINGS).rawPosterUrl, poster);
      assert.equal(
        customPosterForItem({ id: "tt1", poster }, "home", "landscape", SETTINGS).poster,
        poster,
        "a landscape card keeps the full poster"
      );
    }
    const thumbnail = "https://artworks.thetvdb.com/banners/posters/81189-10_t.jpg";
    const item = customPosterForItem({ id: "tt1", poster: thumbnail }, "home", "poster", SETTINGS);
    assert.equal(item.poster, thumbnail);
    assert.equal(item.rawPosterUrl, undefined, "nothing was rewritten, nothing to fall back to");
    for (const other of [
      "https://artworks.thetvdb.com/banners/posters/81189-10.png",
      "https://artworks.thetvdb.com/banners/posters/81189-10.jpg?x=1",
      "https://cdn.example.org/banners/posters/81189-10.jpg"
    ]) {
      assert.equal(
        customPosterForItem({ id: "tt1", poster: other }, "home", "poster", SETTINGS).poster,
        other
      );
    }
  });
});

test("a browser keeps TheTVDB's full poster", () => {
  const poster = THETVDB_POSTERS[1];
  const item = customPosterForItem({ id: "tt1", poster }, "home", "poster", SETTINGS);
  assert.equal(item.poster, poster);
  assert.equal(item.rawPosterUrl, undefined);
});
