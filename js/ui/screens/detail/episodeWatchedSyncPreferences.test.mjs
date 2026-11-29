import assert from "node:assert/strict";
import test from "node:test";

const storageMap = new Map();
globalThis.localStorage = {
  getItem: (key) => (storageMap.has(String(key)) ? storageMap.get(String(key)) : null),
  setItem: (key, value) => storageMap.set(String(key), String(value)),
  removeItem: (key) => storageMap.delete(String(key)),
  key: (index) => Array.from(storageMap.keys())[index] ?? null,
  get length() {
    return storageMap.size;
  }
};

globalThis.HTMLElement = class HTMLElement {};
globalThis.document = {
  documentElement: {
    dir: "ltr",
    lang: "en",
    dataset: {},
    style: { setProperty: () => {} },
    classList: { add() {}, remove() {}, contains: () => false, toggle: () => false }
  },
  body: {
    classList: { add() {}, remove() {}, contains: () => false, toggle: () => false }
  },
  createElement: () => new FakeNode(),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  removeEventListener: () => {}
};

globalThis.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  navigator: { language: "en-US", languages: ["en-US"] }
};

const { LayoutPreferences } = await import("../../../data/local/layoutPreferences.js");
const { createMetaDetailsScreenMethods11 } =
  await import("./metaDetailsScreenMethods-11-sync-rendered-episode-track.js");
const { createMetaDetailsScreenMethods10 } =
  await import("./metaDetailsScreenMethods-10-get-episode-card-presentation.js");
const { formatEpisodeCardDate } =
  await import("./metaDetailsScreenHelpers-06-build-youtube-embed-url.js");
const { I18n } = await import("../../../i18n/index.js");

class FakeNode extends HTMLElement {
  constructor(children = {}) {
    super();
    this.children = children;
    this.dataset = {};
    this.style = { removeProperty() {} };
    this.textContent = "";
    this.innerHTML = "";
    this.classes = new Set();
    this.classList = {
      toggle: (name, force) => (force ? this.classes.add(name) : this.classes.delete(name)),
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
      contains: (name) => this.classes.has(name)
    };
  }
  querySelector(selector) {
    return this.children[selector] || null;
  }
  appendChild(node) {
    return node;
  }
  setAttribute() {}
  removeAttribute() {}
  remove() {}
}

function createEpisodeCard() {
  const image = new FakeNode();
  const card = new FakeNode({
    ".series-episode-thumb": new FakeNode(),
    ".series-episode-image": image,
    ".series-episode-copy": new FakeNode()
  });
  return { card, image };
}

function withPreferenceReads(preferences, run) {
  const originalGet = LayoutPreferences.get;
  let reads = 0;
  LayoutPreferences.get = () => {
    reads += 1;
    return preferences;
  };
  try {
    run();
  } finally {
    LayoutPreferences.get = originalGet;
  }
  return reads;
}

test("syncEpisodePlaybackDom reads layout preferences once per pass", () => {
  const episodes = Array.from({ length: 100 }, (_, index) => ({
    id: `ep${index}`,
    season: 1,
    episode: index + 1
  }));
  const cards = new Map(episodes.map((episode) => [episode.id, createEpisodeCard()]));
  let detailSectionUpdates = 0;
  const screen = {
    ...createMetaDetailsScreenMethods11(),
    meta: { type: "series" },
    episodes,
    episodeProgressMap: new Map(),
    container: {
      querySelector: (selector) =>
        cards.get(/data-video-id="([^"]+)"/.exec(selector)?.[1])?.card || null
    },
    isEpisodeMarkedWatched: (episode) => episode.episode <= 50,
    syncSeriesHeroPlayButtonLabel() {},
    updateRenderedDetailSections() {
      detailSectionUpdates += 1;
    }
  };

  const reads = withPreferenceReads(
    { blurUnwatchedEpisodes: true, detailImdbRatingsVisibility: "HIDE_UNWATCHED_EPISODES" },
    () => screen.syncEpisodePlaybackDom(episodes)
  );

  assert.equal(reads, 1);
  assert.equal(
    detailSectionUpdates,
    1,
    "hidden unwatched ratings still refresh the detail sections"
  );
  assert.equal(
    cards.get("ep0").image.classes.has("is-blurred"),
    false,
    "watched episodes stay sharp"
  );
  assert.equal(
    cards.get("ep99").image.classes.has("is-blurred"),
    true,
    "unwatched episodes are blurred"
  );
});

test("syncEpisodeCardWatchedDom still reads preferences when called for one episode", () => {
  const { card, image } = createEpisodeCard();
  const screen = {
    ...createMetaDetailsScreenMethods11(),
    episodeProgressMap: new Map(),
    container: { querySelector: () => card },
    isEpisodeMarkedWatched: () => false
  };

  const reads = withPreferenceReads({ blurUnwatchedEpisodes: true }, () =>
    screen.syncEpisodeCardWatchedDom({ id: "ep1", season: 1, episode: 1 })
  );

  assert.equal(reads, 1);
  assert.equal(image.classes.has("is-blurred"), true);
});

test("syncRenderedEpisodeTrack reads layout preferences once per pass, not per card", () => {
  const episodes = Array.from({ length: 24 }, (_, index) => ({
    id: `ep${index}`,
    season: 1,
    episode: index + 1,
    title: `Episode ${index + 1}`,
    released: "2024-03-05"
  }));
  const cards = episodes.map((episode, index) => {
    const title = new FakeNode({ ".series-episode-title-text": new FakeNode() });
    const card = new FakeNode({
      ".series-episode-thumb": new FakeNode(),
      ".series-episode-image": new FakeNode(),
      ".series-episode-copy": new FakeNode(),
      ".series-episode-title": title,
      ".series-episode-overview": new FakeNode(),
      ".series-episode-badge": new FakeNode()
    });
    card.dataset.videoId = episode.id;
    card.dataset.episodeIndex = String(index);
    return card;
  });
  const track = new FakeNode();
  track.dataset.scrollKey = "episodes:1";
  track.querySelectorAll = (selector) => (selector.includes("series-episode-card") ? cards : []);
  const screen = {
    ...createMetaDetailsScreenMethods10(),
    ...createMetaDetailsScreenMethods11(),
    selectedSeason: 1,
    episodeVirtualWindow: { season: 1, virtualized: false },
    episodeProgressMap: new Map(),
    seriesRatingsBySeason: new Map(),
    getEpisodeTrackElement: () => track,
    getSelectedSeasonEpisodes: () => episodes,
    isEpisodeMarkedWatched: () => false,
    clearEpisodeTitleMarquee() {},
    container: {
      querySelector: (selector) =>
        cards[Number(/data-video-id="ep(\d+)"/.exec(selector)?.[1])] || null
    }
  };
  let synced = false;
  const reads = withPreferenceReads({ blurUnwatchedEpisodes: true }, () => {
    synced = screen.syncRenderedEpisodeTrack();
  });
  assert.equal(synced, true);
  assert.equal(reads, 1);
});

test("episode card dates read exactly as toLocaleDateString wrote them", () => {
  const options = { month: "long", day: "numeric", year: "numeric" };
  const dates = ["2024-03-05", "1999-12-31", "2026-02-29", "2010-07-04T21:00:00Z", "bad", ""];
  const original = I18n.getLocale;
  try {
    for (const locale of ["en-US", "it-IT", "de-DE", "ja-JP", "en-US"]) {
      I18n.getLocale = () => locale;
      for (const value of dates) {
        const local = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
        const parsed = local ? new Date(+local[1], +local[2] - 1, +local[3]) : new Date(value);
        const expected =
          value && !Number.isNaN(parsed.getTime())
            ? parsed.toLocaleDateString(locale, options)
            : "";
        assert.equal(formatEpisodeCardDate(value), expected, `${locale} ${value}`);
      }
    }
  } finally {
    I18n.getLocale = original;
  }
});
