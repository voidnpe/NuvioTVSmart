import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  createFramePaceMonitor,
  readForcedTvTier,
  readMeasuredTvTier,
  readStoredTvVerdict,
  storeMeasuredTvTier
} from "./tvAdaptiveTier.js";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value))
  };
}

// Drives the monitor with a fake clock: every frame takes frameMs.
function run({ frameMs, keys, startAt = 60000 }) {
  let clock = startAt;
  const queue = [];
  let slow = null;
  const monitor = createFramePaceMonitor({
    onSlow: (typical) => {
      slow = typical;
    },
    now: () => clock,
    requestFrame: (callback) => queue.push(callback)
  });
  clock += 30000;
  for (let key = 0; key < keys; key += 1) {
    monitor.noteKey();
    while (queue.length) {
      clock += typeof frameMs === "function" ? frameMs(key) : frameMs;
      queue.shift()();
    }
  }
  return { slow, monitor };
}

test("a TV that holds its frame rate is left on the full profile", () => {
  assert.equal(run({ frameMs: 17, keys: 40 }).slow, null);
});

test("a TV that stalls through its animations is reported once, after twelve keys", () => {
  assert.equal(run({ frameMs: 45, keys: 11 }).slow, null);
  const { slow } = run({ frameMs: 45, keys: 30 });
  assert.ok(slow > 60);
});

test("occasional hitches on a fast TV do not demote it", () => {
  const { slow } = run({ frameMs: (key) => (key % 4 === 0 ? 120 : 17), keys: 40 });
  assert.equal(slow, null);
});

test("keys during the warm-up are ignored", () => {
  let clock = 0;
  const queue = [];
  const monitor = createFramePaceMonitor({
    now: () => clock,
    requestFrame: (callback) => queue.push(callback)
  });
  monitor.noteKey();
  assert.equal(queue.length, 0);
  clock = 25000;
  monitor.noteKey();
  assert.equal(queue.length, 1);
});

test("a measured tier only applies to the build that measured it", () => {
  const storage = memoryStorage();
  assert.equal(readMeasuredTvTier("1.0.0", storage), null);
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.0.0", lostMs: 119 }, storage);
  assert.equal(readMeasuredTvTier("1.0.0", storage), "constrained");
  assert.equal(readMeasuredTvTier("1.0.1", storage), null);
});

test("the forced tier accepts only known values and survives broken storage", () => {
  const storage = memoryStorage();
  storage.setItem("nuvio.debug.forceTvTier", "fast");
  assert.equal(readForcedTvTier(storage), null);
  storage.setItem("nuvio.debug.forceTvTier", "full");
  assert.equal(readForcedTvTier(storage), "full");
  const broken = {
    getItem() {
      throw new Error("denied");
    }
  };
  assert.equal(readForcedTvTier(broken), null);
  assert.equal(readMeasuredTvTier("1.0.0", broken), null);
});

test("probes stop after maxProbes when bursts discard every sample, without a verdict", () => {
  const policy = {
    windowMs: 350,
    sampleKeys: 12,
    frameMs: 16.7,
    lateFrameMs: 25,
    slowLostMs: 90,
    consecutiveSlowWindows: 2,
    warmupMs: 0
  };
  let started = 0;
  let clock = 0;
  let undecided = 0;
  const queue = [];
  const monitor = createFramePaceMonitor({
    onSlow: () => assert.fail("no verdict expected"),
    onFast: () => assert.fail("no verdict expected"),
    onUndecided: () => (undecided += 1),
    now: () => clock,
    requestFrame: (callback) => queue.push(callback),
    // Allowed when the probe starts, refused when it ends (a burst came in).
    shouldSample: () => queue.length === 0 && (started += 1) > 0 && clock % 2 === 0,
    policy
  });
  for (let key = 0; key < 200; key += 1) {
    clock = key * 1000;
    monitor.noteKey();
    while (queue.length) {
      clock += 17;
      queue.shift()();
    }
  }
  assert.equal(monitor.getStats().probes, 48);
  assert.equal(monitor.getStats().windowsCompleted, 0);
  assert.equal(undecided, 1);
});

test("a launch left undecided keeps the verdict an earlier build stored", async () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
  assert.equal(readStoredTvVerdict(storage), null);
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.5.211", lostMs: 120 }, storage);
  assert.deepEqual(readStoredTvVerdict(storage), { tier: "constrained", lostMs: 120 });
  assert.equal(readMeasuredTvTier("1.5.212", storage), null, "not this build's own verdict");

  const app = await readFile(new URL("../app.js", import.meta.url), "utf8");
  const watch = app.slice(app.indexOf("function watchTvFramePace()"));
  assert.match(
    watch,
    /onUndecided: \(\) => \{\s*detachListener\(\);[^}]*const previous = readStoredTvVerdict\(\);\s*if \(previous\) \{\s*storeMeasuredTvTier\(\{\s*tier: previous\.tier,\s*appVersion: APP_VERSION/
  );
});

test("after maxProbes the windows measured so far decide", () => {
  const policy = {
    windowMs: 350,
    sampleKeys: 2,
    frameMs: 16.7,
    lateFrameMs: 25,
    slowLostMs: 90,
    consecutiveSlowWindows: 2,
    warmupMs: 0,
    maxProbes: 6
  };
  let clock = 0;
  const queue = [];
  const verdicts = [];
  // Alternating slow and fast windows never reach two in a row.
  const frameFor = (probe) => (Math.floor((probe - 1) / 2) % 2 === 0 ? 45 : 17);
  const monitor = createFramePaceMonitor({
    onSlow: (typical) => verdicts.push(["slow", typical]),
    onFast: (typical) => verdicts.push(["fast", typical]),
    now: () => clock,
    requestFrame: (callback) => queue.push(callback),
    policy
  });
  for (let key = 0; key < 20; key += 1) {
    clock = key * 1000;
    monitor.noteKey();
    const probe = monitor.getStats().probes;
    while (queue.length) {
      clock += frameFor(probe);
      queue.shift()();
    }
  }
  assert.equal(monitor.getStats().probes, 6);
  assert.equal(monitor.getStats().windowsCompleted, 3);
  assert.equal(verdicts.length, 1);
  assert.equal(verdicts[0][0], "slow");
});
