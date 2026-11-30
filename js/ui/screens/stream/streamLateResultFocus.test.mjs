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

const { createStreamScreenMethods01 } =
  await import("./streamScreenMethods-01-cancel-scheduled-render.js");
const { createStreamScreenMethods09 } = await import("./streamScreenMethods-09-render.js");

const stream = (name) => ({
  name,
  title: name,
  url: `https://streams.test/${name}.mkv`,
  addonName: name
});

function createScreen(focusState) {
  const screen = {
    ...createStreamScreenMethods01(),
    ...createStreamScreenMethods09(),
    container: { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] },
    params: {},
    streams: [],
    sourceChips: [],
    focusState,
    listScrollTop: 0,
    streamUserMovedFocus: true,
    streamVirtualFocusReset: false,
    streamVirtualized: false,
    autoResumeUiActive: false,
    cancelScheduledRender() {},
    getHeaderMeta: () => ({
      isSeries: false,
      title: "Demo",
      subtitle: "",
      episodeLabel: "",
      detailLine: "",
      resumeLabel: ""
    }),
    getBackdropUrl: () => "",
    buildSourceChipMarkup: () => "",
    getFilteredStreams() {
      return this.streams;
    },
    hasPendingSourceLoads: () => false,
    shouldUseStreamVirtualization: () => false,
    areAddonLogosReady: () => true,
    renderStreamCard: (item, index) =>
      `<div class="stream-route-card-row" data-stream-row="${index}">${item.name}</div>`,
    renderStableStreamLoadingRow: () => "",
    renderStableStreamEmptyState: () => "",
    applyAddonFilterDomState() {},
    renderContinueWatchingResumeOverlay: () => "",
    renderAutoPlayOverlay: () => "",
    restoreScrollPosition() {},
    hydrateVisibleStreamBadges() {},
    bindAddonLogoFallbacks() {},
    applyFocus() {},
    bindListScrollState() {}
  };
  return screen;
}

function renderWith(screen, streams) {
  screen.streams = streams;
  const previousWarn = console.warn;
  console.warn = () => {};
  try {
    screen.render();
  } finally {
    console.warn = previousWarn;
  }
}

test("eager Stream list keeps the focused source when a late result sorts above it", () => {
  const [a, b, c] = ["A", "B", "C"].map(stream);
  const screen = createScreen({ zone: "card", row: 0, action: "play" });
  renderWith(screen, [a, b]);
  screen.focusState = { ...screen.focusState, row: 1, index: 1 };

  renderWith(screen, [c, a, b]);

  assert.equal(screen.focusState.zone, "card");
  assert.equal(screen.focusState.row, 2, "focus must follow source B to its new row");
});

test("eager Stream list keeps the first result rule before the user moves focus", () => {
  const [a, b, c] = ["A", "B", "C"].map(stream);
  const screen = createScreen({ zone: "card", row: 0, action: "play" });
  screen.streamUserMovedFocus = false;
  renderWith(screen, [a, b]);

  renderWith(screen, [c, a, b]);

  assert.equal(
    screen.focusState.row,
    0,
    "an earlier source still replaces the initial first result"
  );
});

test("eager Stream list leaves filter focus alone when late results arrive", () => {
  const [a, b, c] = ["A", "B", "C"].map(stream);
  const screen = createScreen({ zone: "card", row: 1, action: "play" });
  renderWith(screen, [a, b]);
  screen.focusState = { zone: "filter", index: 1 };

  renderWith(screen, [c, a, b]);

  assert.deepEqual(screen.focusState, { zone: "filter", index: 1 });
});

// A container that keeps the route's shell, chip track and list as nodes, so
// a test can see which of them a render writes.
function mountedContainer() {
  const writes = [];
  const node = (name) => {
    let html = "";
    return {
      scrollLeft: 0,
      get innerHTML() {
        return html;
      },
      set innerHTML(value) {
        writes.push(name);
        html = value;
      }
    };
  };
  const backdrop = { style: { transition: "" } };
  const shell = {
    className: "",
    querySelector: (selector) => (selector === ".stream-route-backdrop" ? backdrop : null)
  };
  const chipTrack = node("chips");
  const list = node("list");
  let routeHtml = "";
  return {
    writes,
    shell,
    backdrop,
    chipTrack,
    list,
    get innerHTML() {
      return routeHtml;
    },
    set innerHTML(value) {
      writes.push("route");
      routeHtml = value;
    },
    querySelector(selector) {
      if (!routeHtml) return null;
      if (selector === ".stream-route-shell") return shell;
      if (selector === ".stream-route-chip-track") return chipTrack;
      if (selector === ".stream-route-list") return list;
      return null;
    },
    querySelectorAll: () => []
  };
}

test("a late source rewrites the list, not the whole route", () => {
  const [a, b, c] = ["A", "B", "C"].map(stream);
  const screen = createScreen({ zone: "card", row: 1, action: "play" });
  const container = mountedContainer();
  screen.container = container;
  let chips = '<button class="stream-route-chip">All</button>';
  screen.buildSourceChipMarkup = () => chips;
  renderWith(screen, [a, b]);
  // The second render marks the shell stable (no entrance animation).
  renderWith(screen, [a, b]);
  assert.deepEqual(container.writes, ["route"]);
  assert.equal(container.shell.className, "stream-route-shell stable");
  container.writes.length = 0;

  renderWith(screen, [c, a, b]);
  assert.deepEqual(container.writes, ["list"], "the backdrop and header stay");
  assert.match(container.list.innerHTML, /data-stream-row="0">C</);
  assert.equal(screen.focusState.row, 2, "focus still follows source B");

  chips += '<button class="stream-route-chip">C</button>';
  container.chipTrack.scrollLeft = 120;
  renderWith(screen, [c, a, b]);
  assert.deepEqual(container.writes, ["list", "chips"]);
  assert.equal(container.chipTrack.scrollLeft, 0, "as fresh as a full write left it");

  renderWith(screen, [c, a, b]);
  assert.equal(container.writes.length, 2, "unchanged markup writes nothing");

  // In-place filter changes reset renderedMarkup: both parts are written again.
  screen.renderedMarkup = null;
  renderWith(screen, [c, a, b]);
  assert.deepEqual(container.writes.slice(2), ["chips", "list"], "the shell stays");

  container.writes.length = 0;
  screen.hasPendingSourceLoads = () => true;
  renderWith(screen, [c, a, b]);
  assert.deepEqual(container.writes, [], "the loading class changes in place");
  assert.equal(container.shell.className, "stream-route-shell stable is-loading");
  assert.equal(container.backdrop.style.transition, "", "the backdrop keeps its own transition");

  screen.getHeaderMeta = () => ({
    isSeries: false,
    title: "Demo",
    resumeLabel: "Resume from 10:00"
  });
  renderWith(screen, [c, a, b]);
  assert.deepEqual(container.writes, ["route"], "a change outside the parts is written whole");

  // As after cleanup and mount.
  screen.renderedMarkup = null;
  screen.renderedStreamParts = null;
  renderWith(screen, [c, a, b]);
  assert.deepEqual(container.writes, ["route", "route"], "a new visit is written whole");
});

// The same focus rules on the windowed path, which every list longer than a
// dozen cards takes from its first render.
function createWindowedScreen(focusState) {
  const screen = createScreen(focusState);
  screen.shouldUseStreamVirtualization =
    createStreamScreenMethods01().shouldUseStreamVirtualization;
  screen.requestStreamVirtualMeasure = () => {};
  screen.requestStreamVirtualSync = () => {};
  return screen;
}
const many = (count, prefix = "S") =>
  Array.from({ length: count }, (_, index) => stream(`${prefix}${index}`));

test("a list longer than a dozen cards is windowed from its first render", () => {
  const screen = createWindowedScreen({ zone: "card", row: 0, action: "play" });
  assert.equal(screen.shouldUseStreamVirtualization(many(12)), false);
  renderWith(screen, many(13));
  assert.equal(screen.streamVirtualized, true);
  // The viewport and its overscan below, at the estimated card height: seven
  // of the thirteen cards, more than the six-card minimum.
  const { start, end } = screen.streamVirtualWindow;
  assert.deepEqual([start, end], [0, 6]);
});

test("windowed Stream list keeps the focused source when a late result sorts above it", () => {
  const list = many(20);
  const screen = createWindowedScreen({ zone: "card", row: 0, action: "play" });
  renderWith(screen, list);
  screen.focusState = { ...screen.focusState, row: 5, index: 5 };

  renderWith(screen, [stream("Late"), ...list]);

  assert.equal(screen.focusState.zone, "card");
  assert.equal(screen.focusState.row, 6, "focus must follow S5 to its new row");
});

test("windowed Stream list keeps the first result rule before the user moves focus", () => {
  const list = many(20);
  const screen = createWindowedScreen({ zone: "card", row: 0, action: "play" });
  screen.streamUserMovedFocus = false;
  renderWith(screen, list);

  renderWith(screen, [stream("Late"), ...list]);

  assert.equal(
    screen.focusState.row,
    0,
    "an earlier source still replaces the initial first result"
  );
});

test("windowed Stream list leaves filter focus alone when late results arrive", () => {
  const list = many(20);
  const screen = createWindowedScreen({ zone: "card", row: 1, action: "play" });
  renderWith(screen, list);
  screen.focusState = { zone: "filter", index: 1 };

  renderWith(screen, [stream("Late"), ...list]);

  assert.deepEqual(screen.focusState, { zone: "filter", index: 1 });
});

test("a chip move back to a source puts its cards back instead of parsing them", () => {
  const container = mountedContainer();
  // The list node keeps the parsed cards as child nodes.
  const { list } = container;
  let parsed = 0;
  let html = "";
  Object.defineProperty(list, "innerHTML", {
    get: () => html,
    set(value) {
      container.writes.push("list");
      html = value;
      parsed += 1;
      list.childNodes = [{ markup: value }];
    }
  });
  list.childNodes = [];
  list.querySelectorAll = () => [];
  list.replaceChildren = (...nodes) => {
    container.writes.push("list-kept");
    list.childNodes = nodes;
    html = nodes[0]?.markup || "";
  };
  const screen = createScreen({ zone: "filter", index: 1 });
  screen.container = container;
  const [a, b, c] = ["A", "B", "C"].map(stream);
  renderWith(screen, [c]); // the route, written whole
  renderWith(screen, [c]);
  renderWith(screen, [a, b]); // a source
  const firstCards = list.childNodes;
  renderWith(screen, [c]); // the next source
  renderWith(screen, [a, b]); // and back
  assert.equal(list.childNodes[0], firstCards[0], "the same card nodes");
  assert.equal(container.writes.at(-1), "list-kept");
  assert.equal(parsed, 2, "each list parsed once");

  // After a virtual window rebind the list is no longer what its markup made.
  screen.streamListDomChanged = true;
  renderWith(screen, [c]);
  renderWith(screen, [a, b]);
  assert.equal(container.writes.at(-1), "list", "a changed list is not kept");
});
