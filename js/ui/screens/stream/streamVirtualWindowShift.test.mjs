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
  body: { classList: { add() {}, remove() {}, contains: () => false, toggle: () => false } },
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

const { createStreamScreenMethods01 } =
  await import("./streamScreenMethods-01-cancel-scheduled-render.js");

// A window node that records how its rows were written. Each card is one token.
function fakeWindowNode() {
  const node = { children: [], dataset: {}, parsed: 0, wholeWrites: 0 };
  const parse = (html) =>
    Array.from(String(html).matchAll(/<row (\d+)>/g), ([, index]) => {
      node.parsed += 1;
      const row = {
        dataset: { streamRow: index, streamKey: `k${index}` },
        remove() {
          node.children.splice(node.children.indexOf(row), 1);
        }
      };
      return row;
    });
  Object.defineProperty(node, "innerHTML", {
    set(html) {
      node.wholeWrites += 1;
      node.children = parse(html);
    }
  });
  Object.defineProperty(node, "childElementCount", { get: () => node.children.length });
  node.insertAdjacentHTML = (where, html) => {
    const rows = parse(html);
    node.children =
      where === "afterbegin" ? [...rows, ...node.children] : [...node.children, ...rows];
  };
  node.querySelectorAll = () => node.children;
  return node;
}

function screenWith(streams) {
  const windowNode = fakeWindowNode();
  const spacer = { style: {} };
  const track = {
    dataset: {},
    querySelector: (selector) =>
      selector.includes("data-stream-virtual-window") ? windowNode : spacer
  };
  const list = {
    scrollTop: 0,
    clientHeight: 720,
    querySelector: () => track,
    contains: () => false
  };
  const screen = {
    ...createStreamScreenMethods01(),
    container: {
      querySelector: (selector) => (selector === ".stream-route-list" ? list : null),
      querySelectorAll: () => []
    },
    streamVirtualized: true,
    streamVirtualHeights: new Map(),
    streamVirtualRowGap: 40,
    getFilteredStreams: () => streams.current,
    getListScrollTop: () => list.scrollTop,
    renderStreamCard: (stream, index) => `<row ${index}>`,
    hydrateVisibleStreamBadges() {},
    bindAddonLogoFallbacks() {},
    requestStreamVirtualMeasure() {},
    restoreStreamVirtualScrollPosition() {}
  };
  return { screen, list, windowNode };
}

const sources = (prefix, count) =>
  Array.from({ length: count }, (_, index) => ({
    name: `${prefix}${index}`,
    url: `https://streams.test/${prefix}${index}.mkv`
  }));

test("a D-pad step writes only the cards that enter the Stream window", () => {
  const streams = { current: sources("a", 60) };
  const { screen, list, windowNode } = screenWith(streams);
  screen.syncStreamVirtualization(null, { force: true });
  const first = screen.streamVirtualWindow;
  assert.equal(windowNode.wholeWrites, 1);
  assert.equal(windowNode.children.length, first.end - first.start + 1);

  // Scroll down until the window moves; the rows it still covers stay mounted.
  const kept = new Map(windowNode.children.map((row) => [row.dataset.streamRow, row]));
  const parsedBefore = windowNode.parsed;
  list.scrollTop = 2000;
  screen.syncStreamVirtualization(null);
  const next = screen.streamVirtualWindow;
  assert.ok(next.start > first.start, "the window moved");
  assert.equal(windowNode.wholeWrites, 1, "no whole-window write");
  assert.deepEqual(
    windowNode.children.map((row) => Number(row.dataset.streamRow)),
    Array.from({ length: next.end - next.start + 1 }, (_, offset) => next.start + offset),
    "the window's rows in order"
  );
  const reused = windowNode.children.filter(
    (row) => kept.get(row.dataset.streamRow) === row
  ).length;
  assert.equal(
    reused,
    first.end - next.start + 1,
    "every row still in the window is the same node"
  );
  assert.equal(
    windowNode.parsed - parsedBefore,
    next.end - first.end,
    "only the entering rows are parsed"
  );

  // Another list (a chip move, a late source) is written whole.
  streams.current = sources("b", 60);
  list.scrollTop = 2400;
  screen.syncStreamVirtualization(null);
  assert.equal(windowNode.wholeWrites, 2);
});
