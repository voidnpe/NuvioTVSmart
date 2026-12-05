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
globalThis.HTMLImageElement = class HTMLImageElement {};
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

const { createStreamScreenMethods05 } =
  await import("./streamScreenMethods-05-maybe-auto-resume-stream.js");
const { createStreamScreenMethods06 } =
  await import("./streamScreenMethods-06-apply-addon-filter-dom-state.js");
const { createStreamScreenMethods07 } =
  await import("./streamScreenMethods-07-restore-stream-virtual-scroll-position.js");
const { createStreamScreenMethods10 } = await import("./streamScreenMethods-10-play-stream.js");

function classes() {
  const set = new Set();
  return {
    add: (name) => set.add(name),
    remove: (name) => set.delete(name),
    contains: (name) => set.has(name),
    toggle: (name, on) => (on ? set.add(name) : set.delete(name))
  };
}

// The chip row as a render leaves it: refresh, All, then the sources.
function chipRow(sources) {
  const track = { offsetLeft: 0, clientWidth: 4000, scrollLeft: 0 };
  return ["refresh", "all", ...sources].map((name, index) => ({
    dataset:
      name === "refresh" ? { action: "refreshStreams" } : { action: "setFilter", addon: name },
    classList: classes(),
    offsetParent: track,
    offsetLeft: index * 200,
    offsetWidth: 160,
    focus() {},
    setAttribute() {},
    closest: (selector) => (selector === ".stream-route-chip-track" ? track : null)
  }));
}

// A stream screen whose sources keep answering: the order of the sources
// has already changed, but the render that shows it is still pending, so
// the chips on screen are in the order of the previous render.
function screenUnderLoad({ shown, now, filter, focusState }) {
  const cards = [
    { dataset: { cardAction: "play" }, classList: classes(), focus() {}, closest: () => null }
  ];
  const screen = {
    ...createStreamScreenMethods05(),
    ...createStreamScreenMethods06(),
    ...createStreamScreenMethods07(),
    ...createStreamScreenMethods10(),
    chips: chipRow(shown),
    addonFilter: filter,
    focusState,
    streams: [],
    sourceChips: [],
    renderDelayTimer: 1,
    rendered: 0,
    container: { contains: () => true, querySelector: () => null, querySelectorAll: () => [] },
    getOrderedFilterNames: () => now,
    getFilteredStreams: () => [{ addonName: "any" }],
    getFocusLists() {
      return {
        chips: this.chips,
        rows: [{ row: 0, play: cards[0] }],
        rowCount: 1,
        virtualized: false
      };
    },
    // The pending render runs: the chips now show the current order.
    render() {
      this.renderDelayTimer = null;
      this.rendered += 1;
      this.chips = chipRow(now);
      this.chips.forEach((chip) => {
        if (chip.dataset.addon === this.addonFilter) chip.classList.add("selected");
      });
      this.focusedElement = null;
      this.applyFocus();
    }
  };
  return screen;
}

const press = (screen, key, keyCode) => screen.onKeyDown({ key, keyCode, preventDefault() {} });
const ringed = (screen) =>
  screen.chips
    .filter((chip) => chip.classList.contains("focused"))
    .map((chip) => chip.dataset.addon);

test("Left or Right on a stream moves focus to the chip next to the shown one", () => {
  // On screen: All, Alpha, Beta, Gamma. Gamma has answered meanwhile and
  // will move ahead of Alpha once the pending render runs.
  const screen = screenUnderLoad({
    shown: ["Alpha", "Beta", "Gamma"],
    now: ["Gamma", "Alpha", "Beta"],
    filter: "Alpha",
    focusState: { zone: "card", row: 0, action: "play" }
  });

  press(screen, "ArrowLeft", 37);

  assert.equal(screen.addonFilter, "all", "the chip left of Alpha on screen is All");
  assert.equal(screen.focusState.zone, "filter", "focus goes to the chip, as on Android");
  assert.deepEqual(ringed(screen), ["all"]);

  screen.addonFilter = "Alpha";
  screen.focusState = { zone: "card", row: 0, action: "play" };
  screen.chips = chipRow(["Alpha", "Beta", "Gamma"]);
  screen.renderDelayTimer = 1;
  press(screen, "ArrowRight", 39);

  assert.equal(screen.addonFilter, "Beta");
  assert.deepEqual(ringed(screen), ["Beta"], "the ring is on the source the list shows");
});

test("Up from the list focuses the selected chip where the chip row shows it", () => {
  const screen = screenUnderLoad({
    shown: ["Alpha", "Beta", "Gamma"],
    now: ["Gamma", "Alpha", "Beta"],
    filter: "Beta",
    focusState: { zone: "card", row: 0, action: "play" }
  });

  press(screen, "ArrowUp", 38);

  assert.equal(screen.rendered, 0, "no render ran yet");
  assert.deepEqual(ringed(screen), ["Beta"]);
  assert.equal(screen.focusState.index, 3);
});
