import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

// The P2P service warm-up from Continue Watching waits for focus to rest on a
// card: passing along the row right after launch starts nothing.

const source = (
  await readFile(new URL("./homeScreenMethods-19-handle-home-dpad.js", import.meta.url), "utf8")
)
  .replace(/^import [\s\S]*?";$/gm, "")
  .replace(/^import [^;]+;$/gm, "")
  .replace(/^export /gm, "");

function setup() {
  const timers = new Map();
  let nextTimer = 0;
  const starts = [];
  const context = vm.createContext({
    internals: {},
    setTimeout: (callback, delay) => {
      nextTimer += 1;
      timers.set(nextTimer, { callback, delay });
      return nextTimer;
    },
    clearTimeout: (id) => timers.delete(id),
    TizenStreamingServerResolver: { warmUpService: () => starts.push(Date.now()) }
  });
  context.globalThis = context;
  vm.runInContext(`${source}\nglobalThis.api = createHomeScreenMethods19();`, context);
  const screen = Object.assign(Object.create(context.api), {
    hasUserInteractedSinceHomePaint: true
  });
  const card = (focused = true) => {
    const classes = new Set(["home-continue-card", ...(focused ? ["focused"] : [])]);
    return {
      isConnected: true,
      classList: { contains: (name) => classes.has(name), remove: (name) => classes.delete(name) }
    };
  };
  const runTimers = () =>
    [...timers.entries()].forEach(([id, timer]) => (timers.delete(id), timer.callback()));
  return {
    screen,
    card,
    starts,
    timers,
    runTimers,
    dwell: context.CONTINUE_WATCHING_WARM_UP_DWELL_MS
  };
}

test("a fast pass along the Continue Watching row starts nothing", () => {
  const { screen, card, starts, timers, runTimers } = setup();
  const cards = [card(), card(), card()];
  cards.forEach((node) => screen.scheduleContinueWatchingServiceWarmUp(node));
  assert.equal(timers.size, 1, "each move cancels the previous wait");
  screen.scheduleContinueWatchingServiceWarmUp({ classList: { contains: () => false } });
  assert.equal(timers.size, 0, "leaving the row cancels the wait");
  runTimers();
  assert.deepEqual(starts, []);
});

test("focus resting on a card starts the service after the dwell", () => {
  const { screen, card, starts, timers, runTimers } = setup();
  screen.scheduleContinueWatchingServiceWarmUp(card());
  assert.equal([...timers.values()][0].delay, 800);
  runTimers();
  assert.equal(starts.length, 1);
});

test("a card no longer focused when the wait ends starts nothing", () => {
  const { screen, card, starts, runTimers } = setup();
  const node = card();
  screen.scheduleContinueWatchingServiceWarmUp(node);
  node.classList.remove("focused");
  runTimers();
  assert.deepEqual(starts, []);
});

test("the initial focus on Continue Watching does not count as a rest", () => {
  const { screen, card, timers } = setup();
  screen.hasUserInteractedSinceHomePaint = false;
  screen.scheduleContinueWatchingServiceWarmUp(card());
  assert.equal(timers.size, 0);
});
