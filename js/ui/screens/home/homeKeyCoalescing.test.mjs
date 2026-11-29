import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const strip = (source) =>
  source
    .replace(/^import [\s\S]*?";$/gm, "")
    .replace(/^import [^;]+;$/gm, "")
    .replace(/^export /gm, "");

const [dpadSource, keySource, cleanupSource] = await Promise.all(
  [
    "./homeScreenMethods-19-handle-home-dpad.js",
    "./homeScreenMethods-28-on-key-down.js",
    "./homeScreenMethods-30-cleanup.js"
  ].map(async (path) => strip(await readFile(new URL(path, import.meta.url), "utf8")))
);

const DIRECTIONS = { 37: "left", 38: "up", 39: "right", 40: "down" };

function card(row, col, rowKey) {
  const classes = new Set(["home-content-card", "focusable"]);
  return {
    id: `${row}:${col}`,
    isConnected: true,
    dataset: { navRow: String(row), navCol: String(col), rowKey },
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name)
    }
  };
}

// Home as handleHomeDpad and onKeyDown see it: rows of cards, a focused card,
// and a focusNode that records what it was asked to do.
function homeScreen({ frames = [] } = {}) {
  const context = vm.createContext({
    setTimeout,
    clearTimeout,
    performance,
    requestAnimationFrame: (callback) => frames.push(callback),
    cancelAnimationFrame() {},
    resetHomeArtworkRescaler() {},
    resetHeroLogoRescaleCache() {},
    resetHeroArtworkWorker() {},
    internals: {
      getLegacySidebarSelectedNode: () => null,
      getModernSidebarSelectedNode: () => null,
      getDirectionFromKeyCode: (code) => DIRECTIONS[code] || null,
      isDirectionalKeyCode: (code) => Boolean(DIRECTIONS[code]),
      MODERN_HOME_CONSTANTS: {},
      Router: {},
      Platform: {
        isBackEvent: (event) => event.keyCode === 10009,
        isTizen: () => false,
        isWebOS: () => false
      },
      ScreenUtils: { hide() {} },
      CW_HOLD_DELAY_MS: 500
    }
  });
  context.globalThis = context;
  vm.runInContext(
    `${dpadSource}\n${keySource}\n${cleanupSource}\nglobalThis.api = { ...createHomeScreenMethods19(), ...createHomeScreenMethods28(), ...createHomeScreenMethods30() };`,
    context
  );
  const rows = [0, 1, 2, 3, 4].map((row) =>
    Array.from({ length: 8 }, (_, col) => card(row, col, `row-${row}`))
  );
  const calls = [];
  let focused = rows[0][0];
  focused.classList.add("focused");
  const screen = Object.assign(Object.create(context.api), {
    navModel: { rows, sidebar: [] },
    layoutMode: "modern",
    layoutPrefs: {},
    container: { querySelector: () => null },
    getCurrentFocusedNode: () => focused,
    isMainNode: (node) => Boolean(node?.dataset?.navRow),
    isSidebarNode: () => false,
    shouldSuspendModernViewportFocusSync: () => false,
    isNodeWithinMainViewport: () => true,
    getNodeRowKey: (node) => node.dataset.rowKey,
    getDirectionalRepeatThrottleMs: () => 0,
    startModernVerticalFastScroll: () => false,
    rememberMainRowFocus(node) {
      this.lastFocusedItemIndexByRowKey = {
        ...(this.lastFocusedItemIndexByRowKey || {}),
        [node.dataset.rowKey]: Number(node.dataset.navCol)
      };
    },
    resolvePreferredNodeForRow(rowNodes) {
      const stored = Number(this.lastFocusedItemIndexByRowKey?.[rowNodes[0].dataset.rowKey]);
      return rowNodes[Number.isFinite(stored) ? stored : 0];
    },
    focusNode(current, target, direction) {
      if (!current || !target || current === target) return false;
      calls.push({ from: current.id, to: target.id, direction });
      current.classList.remove("focused");
      target.classList.add("focused");
      focused = target;
      this.rememberMainRowFocus(target);
      return true;
    },
    pauseActiveTrailerLayersForNavigation() {},
    shouldUseImmediateHorizontalScrollForNode: () => false,
    markUserInteractionSinceHomePaint() {},
    isHomeHoldTarget: () => false,
    cancelPendingContinueWatchingEnter() {},
    cancelPendingContinueWatchingHold() {},
    cancelFocusedPosterFlow() {},
    consumeBackRequest() {},
    openDetailFromNode: (node) => calls.push({ open: node.id })
  });
  return { screen, calls, focused: () => focused, rows };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

// Event times are on the performance clock; leave room for "120 ms ago".
test.before(async () => {
  while (performance.now() < 500) await settle();
});
const key = (keyCode, age) => ({
  keyCode,
  timeStamp: performance.now() - age,
  preventDefault() {}
});

async function press(home, codes, age) {
  for (const code of codes) home.screen.onKeyDown(key(code, age));
  await settle();
}

test("a burst of queued presses moves focus once per run, to where fresh presses end", async () => {
  const burst = [39, 39, 39, 40, 40, 38, 39];
  const fresh = homeScreen();
  await press(fresh, burst, 0);
  const queued = homeScreen();
  await press(queued, burst, 120);

  assert.equal(fresh.calls.length, burst.length, "fresh presses keep one move per key");
  assert.equal(queued.focused().id, fresh.focused().id);
  assert.deepEqual(
    queued.calls.map((call) => call.direction),
    ["right", "down", "up", "right"],
    "one move per run of the same direction"
  );
  assert.deepEqual(
    queued.screen.lastFocusedItemIndexByRowKey,
    fresh.screen.lastFocusedItemIndexByRowKey,
    "every passed card is remembered as fresh presses remember it"
  );
});

test("nothing moves until the burst is over, then one move from the start", async () => {
  const home = homeScreen();
  for (let index = 0; index < 4; index++) home.screen.onKeyDown(key(39, 80));
  assert.equal(home.calls.length, 0);
  await settle();
  assert.deepEqual(home.calls, [{ from: "0:0", to: "0:4", direction: "right" }]);
});

test("Enter, a fresh press or a repeat settles the burst first", async () => {
  const enter = homeScreen();
  enter.screen.onKeyDown(key(39, 80));
  enter.screen.onKeyDown(key(39, 80));
  enter.screen.onKeyDown({ keyCode: 13, timeStamp: performance.now(), preventDefault() {} });
  assert.equal(enter.focused().id, "0:2", "Enter acts on the card the burst reached");

  const fresh = homeScreen();
  fresh.screen.onKeyDown(key(39, 80));
  fresh.screen.onKeyDown(key(39, 0));
  assert.deepEqual(
    fresh.calls.map((call) => call.to),
    ["0:1", "0:2"],
    "a fresh press commits the burst, then moves as today"
  );

  const repeat = homeScreen();
  repeat.screen.onKeyDown(key(40, 80));
  repeat.screen.onKeyDown({ ...key(40, 80), repeat: true });
  assert.deepEqual(
    repeat.calls.map((call) => call.to),
    ["1:0", "2:0"]
  );
  await settle();
  assert.equal(repeat.calls.length, 2, "nothing left pending");
});

test("an edge the burst cannot cross falls back to the full path", async () => {
  const home = homeScreen();
  await press(home, [38, 38], 80);
  assert.equal(home.calls.length, 0, "no row above: nothing to move, as today");
  await press(home, [37], 80);
  assert.equal(home.focused().id, "0:0");
});

test("keys behind a committed burst do not pull focus back to the old viewport", async () => {
  // The camera only follows on the next frame: until then, rows below the
  // first two are outside the viewport.
  const frames = [];
  const home = homeScreen({ frames });
  const syncs = [];
  home.screen.isNodeWithinMainViewport = (node) => Number(node.dataset.navRow) < 2;
  home.screen.syncMainFocusToViewport = () => {
    syncs.push(home.focused().id);
    return home.rows[1][0];
  };
  await press(home, [40, 40, 40], 80);
  assert.equal(home.focused().id, "3:0");
  home.screen.onKeyDown(key(39, 80));
  await settle();
  assert.deepEqual(syncs, [], "no viewport re-sync before the camera has moved");
  assert.equal(home.focused().id, "3:1", "the next key moves on from where the burst ended");

  frames.splice(0).forEach((frame) => frame());
  home.screen.onKeyDown(key(40, 0));
  assert.deepEqual(syncs, ["3:1"], "after a frame a fresh press checks the viewport as today");
});

test("leaving Home drops a queued burst: no focus move on the hidden Home", async () => {
  const frames = [];
  const home = homeScreen({ frames });
  const stub = () => {};
  Object.assign(home.screen, {
    container: {
      childNodes: [],
      classList: { add: stub, remove: stub },
      style: { removeProperty: stub }
    },
    rows: [],
    cancelAllScrollAnimations: stub,
    cancelModernSidebarPillAutoCollapse: stub,
    destroyHomeHoldDialog: stub,
    unlockHomeHoldFocus: stub,
    persistCurrentFocusState: stub,
    cancelInitialHomeLoadTimeout: stub,
    cancelScheduledRender: stub,
    cancelModernCameraFollow: stub,
    endModernVerticalFastScroll: stub,
    stopHeroRotation: stub,
    cancelPendingHeroFocus: stub,
    clearFocusedPosterFlowState: stub,
    collapseFocusedPoster: stub,
    clearHomeTrailerLayers: stub,
    teardownGridStickyHeader: stub,
    teardownModernTrackScrollPagination: stub,
    teardownContinueWatchingProgressiveRendering: stub,
    releaseAllHomeLazyImages: stub
  });
  const memoryBefore = home.screen.lastFocusedItemIndexByRowKey;
  home.screen.onKeyDown(key(40, 80));
  home.screen.onKeyDown(key(40, 80));
  home.screen.queuedHomeFocusAwaitingFrame = true;
  home.screen.cleanup();
  await settle();
  assert.equal(home.calls.length, 0, "the hidden Home keeps its focus");
  assert.equal(home.screen.pendingHomeFocus, null);
  assert.equal(home.screen.queuedHomeFocusAwaitingFrame, false);
  assert.equal(
    home.screen.lastFocusedItemIndexByRowKey,
    memoryBefore,
    "the rows the burst passed forget it again"
  );
});
