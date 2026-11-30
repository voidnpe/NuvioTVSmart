import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

// On Tizen an expanding poster changes width in one step and the cards
// after it slide by transform from where they were (D14).
const source = (
  await readFile(new URL("./homeScreenMethods-13-mount-trailer-layer.js", import.meta.url), "utf8")
)
  .replace(/^import [\s\S]*?";$/gm, "")
  .replace(/^import [^;]+;$/gm, "")
  .replace(/^export /gm, "");

function load(tizen) {
  const context = vm.createContext({
    console,
    innerWidth: 1920,
    internals: {},
    getHomeTrackCardParent: (track) => track,
    document: {
      documentElement: { classList: { contains: (name) => tizen && name === "tizen-tv" } }
    }
  });
  context.globalThis = context;
  vm.runInContext(`${source}\nglobalThis.api = createHomeScreenMethods13();`, context);
  return context.api;
}

// A row whose cards sit at `before` until the change runs, then at `after`.
function row(before, after) {
  let moved = false;
  const cards = before.map((left, index) => ({
    animations: [],
    get offsetLeft() {
      return moved ? after[index] : left;
    },
    getBoundingClientRect() {
      const x = moved ? after[index] : left;
      return { left: x, right: x + 220 };
    },
    animate(keyframes, options) {
      this.animations.push({ keyframes: JSON.parse(JSON.stringify(keyframes)), options });
    }
  }));
  return { track: { children: cards }, cards, move: () => (moved = true) };
}

test("cards that moved slide from their old place, in both directions", () => {
  const api = load(true);
  // Right from expanded card 1 to card 2: card 1 shrinks by 380, card 2 grows
  // by 380. Card 2 moves left; the cards after it end where they were.
  const { track, cards, move } = row(
    [0, 640, 900, 1160, 1420, 2600],
    [0, 260, 900, 1160, 1420, 2600]
  );
  api.slidePosterCards.call(api, track, move);
  assert.deepEqual(
    cards.map((card) => card.animations.length),
    [0, 1, 0, 0, 0, 0],
    "only the card whose place changed"
  );
  assert.deepEqual(cards[1].animations[0].keyframes, [
    { transform: "translateX(380px)" },
    { transform: "translateX(0)" }
  ]);
  assert.equal(cards[1].animations[0].options.duration, 180);
  assert.equal(cards[1].animations[0].options.easing, "ease-out");
  assert.equal(cards[1].animations[0].options.composite, "add");

  // Left: the expanded card ahead collapses; the cards after it move left,
  // and a card that stays off screen is left alone.
  const left = row([0, 640, 900, 1160, 2160, 2660], [0, 260, 520, 780, 1780, 2280]);
  api.slidePosterCards.call(api, left.track, left.move);
  assert.deepEqual(
    left.cards.map((card) => card.animations.length),
    [0, 1, 1, 1, 1, 0]
  );
  assert.equal(left.cards[4].animations[0].keyframes[0].transform, "translateX(380px)");
});

test("a change inside a slide is part of it, and other platforms only change", () => {
  const api = load(true);
  const outer = row([0, 260], [0, 640]);
  api.slidePosterCards.call(api, outer.track, () => {
    api.slidePosterCards.call(api, outer.track, outer.move);
  });
  assert.equal(outer.cards[1].animations.length, 1, "one slide, not two");

  const constrained = load(true);
  constrained.isPerformanceConstrained = () => true;
  assert.equal(constrained.isTizenPosterSlide(), false, "constrained runtimes do not slide");

  const browser = load(false);
  const plain = row([0, 260], [0, 640]);
  let changed = false;
  browser.slidePosterCards.call(browser, plain.track, () => {
    changed = true;
    plain.move();
  });
  assert.equal(changed, true);
  assert.equal(plain.cards[1].animations.length, 0);
});

test("on Tizen the poster card does not transition its width", async () => {
  const css = (
    await readFile(new URL("../../../../css/components-17.css", import.meta.url), "utf8")
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(
    /\.tizen-tv:not\(\.performance-constrained\) \.home-screen-shell\.home-layout-modern \.home-poster-card\s*\{([^}]*)\}/
  );
  assert.ok(rule, "a Tizen rule for the poster card");
  assert.doesNotMatch(rule[1], /flex-basis|min-width|max-width/);
});
