import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = (
  await readFile(new URL("./homeScreenMethods-13-mount-trailer-layer.js", import.meta.url), "utf8")
)
  .replace(/^import [\s\S]*?";$/gm, "")
  .replace(/^import [^;]+;$/gm, "")
  .replace(/^export /gm, "");

class HTMLElement {
  constructor(name) {
    this.name = name;
    this.isConnected = true;
    this.style = { transition: "", setProperty() {} };
    const classes = new Set(["home-poster-card"]);
    this.classList = {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (n) => classes.has(n)
    };
  }
  querySelector() {
    return null;
  }
}

function homeScreen() {
  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    HTMLElement,
    requestAnimationFrame: () => {},
    internals: {}
  });
  context.globalThis = context;
  vm.runInContext(`${source}\nglobalThis.api = createHomeScreenMethods13();`, context);
  const cleaned = [];
  const screen = Object.assign(Object.create(context.api), {
    expandedPosterNode: null,
    isPerformanceConstrained: () => false,
    isModernPosterNode: () => true,
    hydrateFocusedPosterAssets() {},
    revealExpandedPosterTrailingEdge() {},
    scheduleTrailerLayerCleanup: (layer) => cleaned.push(layer),
    setHeroTrailerActive() {},
    container: {
      querySelector: () => null,
      querySelectorAll() {
        throw new Error("a focus move must not search all of Home");
      }
    }
  });
  return { screen, cleaned };
}

test("collapsing with nothing expanded does not search Home", () => {
  const { screen } = homeScreen();
  screen.collapseFocusedPoster();
  screen.collapseFocusedPoster(null, { excludeNode: new HTMLElement("next") });
  assert.equal(screen.expandedPosterNode, null);
});

test("an expanded card and a card with an active trailer are still collapsed", () => {
  const { screen } = homeScreen();
  const first = new HTMLElement("first");
  const second = new HTMLElement("second");
  screen.expandFocusedPoster(first);
  assert.equal(first.classList.contains("is-expanded"), true);
  assert.equal(screen.expandedPosterNode, first);

  screen.expandFocusedPoster(second);
  assert.equal(first.classList.contains("is-expanded"), false, "moving on collapses the last card");
  assert.equal(second.classList.contains("is-expanded"), true);

  // The trailer flow marks the card it plays in; a later collapse must find it
  // even after expandedPosterNode moved on.
  second.classList.add("is-trailer-active");
  screen.trackExpandedPosterCard(second);
  screen.expandedPosterNode = null;
  screen.collapseFocusedPoster();
  assert.equal(second.classList.contains("is-expanded"), false);
  assert.equal(second.classList.contains("is-trailer-active"), false);
  assert.equal(screen.getExpandedPosterCards().length, 0);
});

test("the card being expanded is left alone while the others collapse", () => {
  const { screen } = homeScreen();
  const drawnExpanded = new HTMLElement("rendered");
  drawnExpanded.classList.add("is-expanded");
  screen.trackExpandedPosterCard(drawnExpanded);
  const next = new HTMLElement("next");
  screen.expandFocusedPoster(next);
  assert.equal(drawnExpanded.classList.contains("is-expanded"), false);
  assert.equal(next.classList.contains("is-expanded"), true);
  screen.collapseFocusedPoster(screen.expandedPosterNode, { excludeNode: next });
  assert.equal(next.classList.contains("is-expanded"), true);
});
