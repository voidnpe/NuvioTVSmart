import assert from "node:assert/strict";
import test from "node:test";

globalThis.localStorage ??= {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  key: () => null,
  length: 0
};
const { createHomeScreenMethods18 } = await import("./homeScreenMethods-18-focus-node.js");

// A card whose reads and writes are logged in order.
function card(name, log, track) {
  const classes = new Set();
  return {
    name,
    dataset: { navRow: "1", navCol: "0" },
    classList: {
      add: (cls) => {
        log.push(`write ${name}.${cls}`);
        classes.add(cls);
      },
      remove: (cls) => {
        log.push(`write ${name}.-${cls}`);
        classes.delete(cls);
      },
      contains: (cls) => classes.has(cls)
    },
    closest: (selector) => (selector === ".home-track" ? track : null),
    isConnected: true
  };
}

function trackOf(name, log) {
  return {
    get scrollLeft() {
      log.push(`read ${name}.scrollLeft`);
      return 0;
    }
  };
}

function createScreen(log) {
  const base = {
    ...createHomeScreenMethods18(),
    layoutMode: "modern",
    homeHoldFocusLocked: false,
    expandedPosterNode: null,
    homeRowWindow: null,
    navModel: { rows: [] },
    collectionFocusGifTimer: null,
    collectionFocusGifRaf: 0,
    getExpandedPosterScrollAdjustments: () => ({}),
    focusWithoutAutoScroll: (target) => log.push(`focus ${target.name}`),
    isMainNode: () => true,
    isSidebarNode: () => false,
    isCollectionFolderNode: () => false,
    scheduleModernCameraFollow: () => true
  };
  // Everything else focusNode calls on the screen does nothing here.
  return new Proxy(base, {
    get: (target, key) => (key in target ? target[key] : () => undefined)
  });
}

test("focusNode reads and focuses before it changes classes", () => {
  const log = [];
  const screen = createScreen(log);
  const current = card("current", log, trackOf("currentTrack", log));
  const target = card("target", log, trackOf("targetTrack", log));
  target.dataset.navRow = "2";

  screen.focusNode(current, target, "down");

  const firstWrite = log.findIndex((entry) => entry.startsWith("write "));
  assert.ok(firstWrite > 0, log.join(" | "));
  // Each read or focus() after a class change forced another style and
  // layout pass on every D-pad press.
  assert.ok(log.indexOf("read targetTrack.scrollLeft") < firstWrite, log.join(" | "));
  assert.ok(log.indexOf("focus target") < firstWrite, log.join(" | "));
  assert.equal(log.filter((entry) => entry === "read targetTrack.scrollLeft").length, 1);
  assert.ok(target.classList.contains("focused"));
  assert.ok(!current.classList.contains("focused"));
});
