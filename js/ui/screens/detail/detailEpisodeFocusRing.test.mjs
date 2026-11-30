import assert from "node:assert/strict";
import test from "node:test";
import { placeEpisodeFocusRing } from "./detailEpisodeFocusRing.js";

function classes(initial = []) {
  const set = new Set(initial);
  return {
    add: (name) => set.add(name),
    remove: (name) => set.delete(name),
    contains: (name) => set.has(name)
  };
}

function setup({ tizen = true, hasSupport = true } = {}) {
  const children = [];
  const track = {
    ownerDocument: {
      createElement: () => ({ className: "", style: {}, setAttribute() {} })
    },
    appendChild: (node) => children.push(node),
    querySelector: (selector) =>
      selector.includes("series-episode-focus-ring")
        ? children.find((node) => node.className === "series-episode-focus-ring") || null
        : null,
    querySelectorAll: () => cards.filter((card) => card.classList.contains("is-ring-target"))
  };
  const card = (left) => ({
    offsetLeft: left,
    offsetTop: 0,
    classList: classes(),
    matches: (selector) => selector === ".series-episode-card",
    closest: () => track,
    querySelector: () => ({ offsetLeft: 0, offsetTop: 0, offsetWidth: 640, offsetHeight: 414 })
  });
  const cards = [card(0), card(664)];
  globalThis.document = { documentElement: { classList: classes(tizen ? ["tizen-tv"] : []) } };
  globalThis.CSS = { supports: () => hasSupport };
  globalThis.getComputedStyle = () => ({ borderRadius: "24px" });
  return { cards, children };
}

test("the ring is one element per track, moved to the focused card", () => {
  const { cards, children } = setup();
  placeEpisodeFocusRing(cards[0]);
  placeEpisodeFocusRing(cards[1]);
  assert.equal(children.length, 1);
  const ring = children[0];
  assert.equal(ring.style.transform, "translate(664px, 0px)");
  assert.equal(ring.style.width, "640px");
  assert.equal(ring.style.height, "414px");
  assert.equal(ring.style.borderRadius, "24px");
  assert.equal(cards[0].classList.contains("is-ring-target"), false);
  assert.equal(cards[1].classList.contains("is-ring-target"), true);
});

test("without Tizen or :has the thumb keeps drawing its own ring", () => {
  for (const options of [{ tizen: false }, { hasSupport: false }]) {
    const { cards, children } = setup(options);
    placeEpisodeFocusRing(cards[0]);
    assert.equal(children.length, 0);
    assert.equal(cards[0].classList.contains("is-ring-target"), false);
  }
});
