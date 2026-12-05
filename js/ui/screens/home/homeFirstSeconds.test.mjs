import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import {
  HOME_BACKGROUND_RENDER_MAX_WAIT_MS,
  HOME_ROW_SLICE_SIZE,
  getMountedHomeRows,
  isHomeInputPending,
  postHomeTask
} from "./homeFirstSeconds.js";

// Row answers during Home's first seconds render in a background task, and a
// cold load mounts its rows near the focus first, the rest in later slices.

const source = (
  await readFile(new URL("./homeScreenMethods-04-get-hero-focus-delay.js", import.meta.url), "utf8")
)
  .replace(/^import [\s\S]*?";$/m, "")
  .replace(/^import [^;]+;$/gm, "")
  .replace(/^export /gm, "");

function buildScreen({ withScheduler = true } = {}) {
  const tasks = [];
  const timers = [];
  const input = { pending: false };
  const context = vm.createContext({
    console,
    setTimeout: (callback, delay) => timers.push({ callback, delay }),
    clearTimeout() {},
    navigator: { scheduling: { isInputPending: () => input.pending } },
    internals: {
      Router: { getCurrent: () => "home" },
      MODERN_HOME_CONSTANTS: { verticalScrollSettlePollMs: 80 }
    }
  });
  context.globalThis = context;
  if (withScheduler) {
    context.scheduler = {
      postTask(callback, { priority }) {
        tasks.push({ callback, priority });
        return Promise.resolve();
      }
    };
  }
  context.HOME_ROW_SLICE_SIZE = HOME_ROW_SLICE_SIZE;
  context.HOME_BACKGROUND_RENDER_MAX_WAIT_MS = HOME_BACKGROUND_RENDER_MAX_WAIT_MS;
  context.isHomeInputPending = () => isHomeInputPending(context);
  context.postHomeTask = (callback, priority) => postHomeTask(callback, priority, context);
  vm.runInContext(`${source}\nglobalThis.api = createHomeScreenMethods04();`, context);
  const calls = { render: 0, requestRender: [] };
  const screen = Object.assign(Object.create(context.api), {
    container: {},
    renderedRowMarkups: new Map([["row0", "<section></section>"]]),
    rows: Array.from({ length: 6 }, (_, index) => ({ homeCatalogKey: `row${index}` })),
    getBackgroundRenderDelay: () => 0,
    shouldDeferHomeRenderForInput: () => false,
    render() {
      calls.render += 1;
      this.cancelScheduledRender();
    },
    requestRender(options) {
      calls.requestRender.push(options);
    }
  });
  const runTasks = () => {
    while (tasks.length) tasks.shift().callback();
  };
  return { screen, calls, tasks, timers, input, runTasks };
}

test("row answers that arrive together share one background render", () => {
  const { screen, calls, tasks, runTasks } = buildScreen();
  screen.requestBackgroundRender();
  screen.requestBackgroundRender();
  screen.requestBackgroundRender();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].priority, "background");
  runTasks();
  assert.equal(calls.render, 1);
  assert.deepEqual(calls.requestRender, []);
});

test("a pending key press runs before the background render", () => {
  const { screen, calls, tasks, input, runTasks } = buildScreen();
  input.pending = true;
  screen.requestBackgroundRender();
  tasks.shift().callback();
  assert.equal(calls.render, 0);
  assert.equal(tasks.length, 1, "the render is posted again");
  input.pending = false;
  runTasks();
  assert.equal(calls.render, 1);
});

test("a render in between leaves the background task nothing to do", () => {
  const { screen, calls, runTasks } = buildScreen();
  screen.requestBackgroundRender();
  screen.render();
  runTasks();
  assert.equal(calls.render, 1);
});

test("without scheduler.postTask the frame path is kept", () => {
  const { screen, calls } = buildScreen({ withScheduler: false });
  screen.requestBackgroundRender();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.requestRender)), [{ delayMs: 0 }]);
});

test("the first rows replace the loading state in the next frame", () => {
  const { screen, calls, tasks } = buildScreen();
  screen.renderedRowMarkups = null;
  screen.requestBackgroundRender();
  assert.equal(tasks.length, 0);
  assert.equal(calls.requestRender.length, 1);
});

test("row slices mount the rest of a cold load a few rows at a time", () => {
  const { screen, calls, tasks, runTasks } = buildScreen();
  screen.homeMountedRowLimit = 1;
  screen.scheduleHomeRowSlice();
  screen.scheduleHomeRowSlice();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].priority, "user-visible");
  runTasks();
  assert.equal(screen.homeMountedRowLimit, 1 + HOME_ROW_SLICE_SIZE);
  assert.equal(calls.render, 1);
  screen.homeMountedRowLimit = 5;
  screen.scheduleHomeRowSlice();
  runTasks();
  assert.equal(screen.homeMountedRowLimit, null, "all rows mounted: no limit left");
});

test("row slices fall back to a timer without scheduler.postTask", () => {
  const { screen, calls, timers } = buildScreen({ withScheduler: false });
  screen.homeMountedRowLimit = 1;
  screen.scheduleHomeRowSlice();
  assert.equal(timers.length, 1);
  timers[0].callback();
  assert.equal(calls.render, 1);
});

test("the first render mounts the rows near the focus, in order", () => {
  const rows = Array.from({ length: 8 }, (_, index) => ({ homeCatalogKey: `row${index}` }));
  assert.equal(getMountedHomeRows(rows, null), rows);
  assert.equal(getMountedHomeRows(rows, 8), rows);
  assert.deepEqual(
    getMountedHomeRows(rows, 1).map((row) => row.homeCatalogKey),
    ["row0"]
  );
  assert.deepEqual(
    getMountedHomeRows(rows, 1, "row3").map((row) => row.homeCatalogKey),
    ["row0", "row1", "row2", "row3", "row4"]
  );
  assert.equal(getMountedHomeRows(rows, 1, "row7"), rows);
});

test("a background render starved for a second takes the frame path", () => {
  const { screen, calls, timers, runTasks } = buildScreen();
  screen.requestBackgroundRender();
  const cap = timers.find((timer) => timer.delay === HOME_BACKGROUND_RENDER_MAX_WAIT_MS);
  assert.ok(cap, "a cap timer is set");
  cap.callback();
  assert.deepEqual(calls.requestRender, [undefined]);
  // The background task that finally runs has nothing left to draw.
  runTasks();
  assert.equal(calls.render, 0);
});

test("the cap does nothing once the background render has run", () => {
  const { screen, calls, timers, runTasks } = buildScreen();
  screen.requestBackgroundRender();
  runTasks();
  screen.requestBackgroundRender();
  timers.find((timer) => timer.delay === HOME_BACKGROUND_RENDER_MAX_WAIT_MS).callback();
  assert.equal(calls.render, 1);
  assert.deepEqual(calls.requestRender, [], "an older cap leaves a newer request alone");
});
