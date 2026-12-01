import assert from "node:assert/strict";
import { test } from "node:test";

// Episode thumbnails load when their card comes near the viewport. Details
// scrolls inside .series-detail-content, and an IntersectionObserver margin
// only reaches past the root's own edge, so the observer's root has to be
// that scroller for the cards below the fold to load ahead of the scroll.

globalThis.localStorage = {
  getItem: () => null,
  setItem() {},
  removeItem() {},
  key: () => null,
  length: 0
};

const observers = [];
globalThis.IntersectionObserver = class {
  constructor(callback, options) {
    Object.assign(this, {
      callback,
      options,
      root: options.root ?? null,
      observed: [],
      disconnected: false
    });
    observers.push(this);
  }
  observe(node) {
    this.observed.push(node);
  }
  unobserve(node) {
    this.observed = this.observed.filter((entry) => entry !== node);
  }
  disconnect() {
    this.disconnected = true;
  }
};

const { createMetaDetailsScreenMethods10 } =
  await import("./metaDetailsScreenMethods-10-get-episode-card-presentation.js");

function screen(scroller) {
  const attributes = new Map([["data-thumb", "https://example.test/still.jpg"]]);
  const thumb = {
    style: {},
    closest: (selector) => (selector === ".series-detail-content" ? scroller : null),
    getAttribute: (name) => attributes.get(name) ?? null,
    removeAttribute: (name) => attributes.delete(name)
  };
  const self = Object.assign(Object.create(createMetaDetailsScreenMethods10()), {
    container: { querySelectorAll: () => (attributes.has("data-thumb") ? [thumb] : []) }
  });
  return { self, thumb };
}

test("the thumbnail observer is rooted in the Details scroller, one screen ahead", () => {
  const scroller = { name: "scroller" };
  const { self, thumb } = screen(scroller);
  self.observeEpisodeThumbnails();
  assert.equal(observers.length, 1);
  const [observer] = observers;
  assert.equal(observer.options.root, scroller);
  assert.equal(observer.options.rootMargin, "300px 300px 100% 300px");
  assert.deepEqual(observer.observed, [thumb]);

  observer.callback([{ isIntersecting: false, target: thumb }]);
  assert.equal(thumb.style.backgroundImage, undefined);
  observer.callback([{ isIntersecting: true, target: thumb }]);
  assert.equal(thumb.style.backgroundImage, "url('https://example.test/still.jpg')");
  assert.deepEqual(observer.observed, [], "a loaded thumbnail is no longer observed");
});

test("a new scroller gets a new observer", () => {
  observers.length = 0;
  const first = screen({ name: "first" });
  first.self.observeEpisodeThumbnails();
  const replaced = screen({ name: "second" });
  replaced.self.episodeThumbObserver = first.self.episodeThumbObserver;
  replaced.self.observeEpisodeThumbnails();
  assert.equal(observers.length, 2);
  assert.equal(observers[0].disconnected, true);
  assert.equal(observers[1].options.root.name, "second");

  // The same scroller keeps its observer.
  replaced.self.observeEpisodeThumbnails();
  assert.equal(observers.length, 2);
});
