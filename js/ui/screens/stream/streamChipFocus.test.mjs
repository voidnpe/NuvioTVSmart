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

const { createStreamScreenMethods06 } =
  await import("./streamScreenMethods-06-apply-addon-filter-dom-state.js");
const { createStreamScreenMethods07 } =
  await import("./streamScreenMethods-07-restore-stream-virtual-scroll-position.js");

function classes() {
  const set = new Set();
  return {
    add: (name) => set.add(name),
    remove: (name) => set.delete(name),
    contains: (name) => set.has(name)
  };
}

// The chip row as Nuvio lays it out at 1920x1080: the track is not
// positioned and sits 800 px into the stream panel, its offset parent.
function chipRow(
  names,
  { trackLeft = 800, width = 160, gap = 32, padding = 16, clientWidth = 992 } = {}
) {
  const panel = { className: "stream-route-content" };
  const track = { offsetLeft: trackLeft, offsetParent: panel, clientWidth, scrollLeft: 0 };
  const chips = names.map((name, index) => ({
    dataset:
      name === "refresh" ? { action: "refreshStreams" } : { action: "setFilter", addon: name },
    classList: classes(),
    offsetParent: panel,
    offsetLeft: trackLeft + padding + index * (width + gap),
    offsetWidth: width,
    focus() {},
    closest: (selector) => (selector === ".stream-route-chip-track" ? track : null)
  }));
  return { track, chips };
}

function createScreen(row) {
  return {
    ...createStreamScreenMethods06(),
    ...createStreamScreenMethods07(),
    container: { contains: () => true, querySelector: () => null },
    focusState: { zone: "filter", index: 1 },
    getFocusLists: () => ({ chips: row.chips, rows: [], rowCount: 0, virtualized: false })
  };
}

function visible(track, chip) {
  const left = chip.offsetLeft - track.offsetLeft;
  return (
    left >= track.scrollLeft && left + chip.offsetWidth <= track.scrollLeft + track.clientWidth
  );
}

test("the focused source chip is scrolled into view, also far along the row", () => {
  const names = ["refresh", "all", "Alpha", "Beta", "Gamma", "Epsilon", "Delta", "Zeta", "Eta"];
  const row = chipRow(names);
  const screen = createScreen(row);
  names.forEach((_, index) => {
    screen.focusState = { zone: "filter", index };
    screen.applyFocus();
    assert.ok(
      visible(row.track, row.chips[index]),
      `${names[index]} at scroll ${row.track.scrollLeft}`
    );
  });
  for (let index = names.length - 1; index >= 0; index -= 1) {
    screen.focusState = { zone: "filter", index };
    screen.applyFocus();
    assert.ok(
      visible(row.track, row.chips[index]),
      `${names[index]} back at scroll ${row.track.scrollLeft}`
    );
  }
});

test("focus stays on its source chip when late results reorder the row", () => {
  const before = chipRow(["refresh", "all", "Alpha", "Beta", "Gamma", "Delta"]);
  const screen = createScreen(before);
  screen.focusState = { zone: "filter", index: 4 };
  screen.applyFocus();
  assert.equal(screen.focusState.key, "Gamma");

  // Beta answered with nothing and moved behind the sources with results.
  const after = chipRow(["refresh", "all", "Alpha", "Gamma", "Delta", "Beta"]);
  screen.getFocusLists = () => ({ chips: after.chips, rows: [], rowCount: 0, virtualized: false });
  screen.applyFocus();
  assert.equal(screen.focusState.index, 3);
  assert.ok(after.chips[3].classList.contains("focused"), "Gamma keeps the focus");
  assert.ok(visible(after.track, after.chips[3]));
});

test("a focused chip that left the row gives way to the chip at its place", () => {
  const before = chipRow(["refresh", "all", "Alpha", "Removed", "Gamma"]);
  const screen = createScreen(before);
  screen.focusState = { zone: "filter", index: 3 };
  screen.applyFocus();
  const after = chipRow(["refresh", "all", "Alpha", "Gamma"]);
  screen.getFocusLists = () => ({ chips: after.chips, rows: [], rowCount: 0, virtualized: false });
  screen.applyFocus();
  assert.deepEqual(screen.focusState, { zone: "filter", index: 3, key: "Gamma" });
});

test("a chip track that is itself the offset parent scrolls from its own coordinates", () => {
  const row = chipRow(["refresh", "all", "a", "b", "c", "d", "e", "f"], { trackLeft: 0 });
  row.chips.forEach((chip) => {
    chip.offsetParent = row.track;
  });
  row.track.offsetLeft = 800;
  const screen = createScreen(row);
  screen.focusState = { zone: "filter", index: 7 };
  screen.applyFocus();
  const chip = row.chips[7];
  assert.ok(chip.offsetLeft >= row.track.scrollLeft);
  assert.ok(chip.offsetLeft + chip.offsetWidth <= row.track.scrollLeft + row.track.clientWidth);
});
