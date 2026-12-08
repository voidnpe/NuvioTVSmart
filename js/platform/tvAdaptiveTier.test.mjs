import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  TV_FRAME_PACE_POLICY,
  TV_RECOVERY_TRIAL_POLICY,
  clearMeasuredTvTier,
  createFramePaceMonitor,
  getRecoveryTrialDelayMs,
  readForcedTvTier,
  readMeasuredTvTier,
  readStoredTvVerdict,
  shouldAttemptTvRecoveryTrial,
  storeMeasuredTvTier
} from "./tvAdaptiveTier.js";
import {
  buildHomeActivitySnapshot,
  formatFramePaceContext,
  getFramePaceStatsView,
  recordFramePaceDemotion,
  setFramePaceHomeActivityProvider
} from "../core/diagnostics/framePaceDiagnostics.js";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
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
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.0.0", lostMs: 119 }, storage);
  assert.equal(readMeasuredTvTier("1.0.0", storage), "constrained");
  assert.equal(readMeasuredTvTier("1.0.1", storage), null);
});

test("one slow session does not carry over to the next launch", () => {
  const storage = memoryStorage();
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.0.0", lostMs: 119 }, storage, 1000);
  assert.equal(readMeasuredTvTier("1.0.0", storage, 2000), null);
  // A record from before sessions were counted is one slow session.
  storage.setItem(
    "nuvio.tvMeasuredTier",
    JSON.stringify({ tier: "constrained", appVersion: "1.0.0", at: 1000 })
  );
  assert.equal(readMeasuredTvTier("1.0.0", storage, 2000), null);
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.0.0", lostMs: 119 }, storage, 1500);
  assert.equal(readMeasuredTvTier("1.0.0", storage, 2000), "constrained");
});

test("a confirmed slow tier is measured again after a week, and a steady session clears it", () => {
  const storage = memoryStorage();
  const week = 7 * 24 * 60 * 60 * 1000;
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.0.0" }, storage, 0);
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.0.0" }, storage, 10);
  assert.equal(readMeasuredTvTier("1.0.0", storage, week - 1), "constrained");
  assert.equal(readMeasuredTvTier("1.0.0", storage, week + 10), null);
  // Slow again on the re-check: constrained for another week at once.
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.0.0" }, storage, week + 20);
  assert.equal(readMeasuredTvTier("1.0.0", storage, week + 30), "constrained");
  clearMeasuredTvTier(storage);
  assert.equal(readMeasuredTvTier("1.0.0", storage, week + 30), null);
});

test("a TV that holds its frame rate is reported steady once", () => {
  for (const consecutiveSlowWindows of [1, 2]) {
    let clock = 60000;
    const queue = [];
    let steady = 0;
    const monitor = createFramePaceMonitor({
      onSteady: () => (steady += 1),
      policy: {
        windowMs: 350,
        sampleKeys: 12,
        frameMs: 16.7,
        lateFrameMs: 25,
        slowLostMs: 60,
        consecutiveSlowWindows,
        warmupMs: 0
      },
      now: () => clock,
      requestFrame: (callback) => queue.push(callback)
    });
    for (let key = 0; key < 60; key += 1) {
      monitor.noteKey();
      while (queue.length) {
        clock += 17;
        queue.shift()();
      }
    }
    assert.equal(steady, 1);
  }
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

test("a recovery watch reports steady only after calm windows, and never slow", () => {
  let clock = 0;
  const queue = [];
  let steady = 0;
  let slow = 0;
  const monitor = createFramePaceMonitor({
    onSteady: () => (steady += 1),
    onSlow: () => (slow += 1),
    policy: {
      windowMs: 350,
      sampleKeys: 12,
      frameMs: 16.7,
      lateFrameMs: 25,
      slowLostMs: Infinity,
      steadyLostMs: 15,
      steadyWindows: 4,
      consecutiveSlowWindows: 2,
      warmupMs: 0
    },
    now: () => clock,
    requestFrame: (callback) => queue.push(callback)
  });
  const press = (keys, frameMs) => {
    for (let key = 0; key < keys; key += 1) {
      monitor.noteKey();
      while (queue.length) {
        clock += frameMs;
        queue.shift()();
      }
    }
  };
  // Lagging under load: stays demoted however long it lasts.
  press(48, 45);
  assert.deepEqual([steady, slow], [0, 0]);
  // Three calm windows, then one busy one: the streak starts over.
  press(36, 17);
  press(12, 45);
  press(36, 17);
  assert.equal(steady, 0);
  press(12, 17);
  assert.equal(steady, 1);
  monitor.stop();
  monitor.noteKey();
  assert.equal(queue.length, 0);
});

test("a discrete commit stall is discarded instead of demoting a TV that otherwise holds its frame rate", () => {
  let clock = 60000;
  const queue = [];
  let slow = null;
  const monitor = createFramePaceMonitor({
    onSlow: (typical) => {
      slow = typical;
    },
    policy: {
      ...TV_FRAME_PACE_POLICY,
      warmupMs: 0,
      slowLostMs: 90,
      consecutiveSlowWindows: 2
    },
    now: () => clock,
    requestFrame: (callback) => queue.push(callback)
  });

  // Each key renders a first frame, then a 500 ms commit/decode stall, then
  // smooth frames. That stall is a discrete workload, not steady frame loss.
  for (let key = 0; key < 40; key += 1) {
    monitor.noteKey();
    clock += 16.7;
    queue.shift()(clock);
    clock += 500;
    queue.shift()(clock);
    while (queue.length) {
      clock += 16.7;
      queue.shift()(clock);
    }
  }

  assert.equal(slow, null);
  assert.equal(monitor.getStats().windowsCompleted, 0, "stalled windows must not count");
});

test("sparse slow samples expire instead of chaining into a demotion", () => {
  let clock = 60000;
  const queue = [];
  let slow = null;
  const monitor = createFramePaceMonitor({
    onSlow: (typical) => {
      slow = typical;
    },
    policy: {
      ...TV_FRAME_PACE_POLICY,
      warmupMs: 0,
      sampleKeys: 2,
      slowLostMs: 60,
      consecutiveSlowWindows: 2,
      sampleMaxAgeMs: 30000
    },
    now: () => clock,
    requestFrame: (callback) => queue.push(callback)
  });
  const slowPress = (keys) => {
    for (let key = 0; key < keys; key += 1) {
      monitor.noteKey();
      while (queue.length) {
        clock += 45;
        queue.shift()(clock);
      }
    }
  };

  // One slow window, then a long idle gap: the old window must not pair with
  // the next one as if the two were consecutive.
  slowPress(2);
  assert.equal(monitor.getStats().slowWindowStreak, 1);
  clock += 35000;
  slowPress(2);
  assert.equal(monitor.getStats().slowWindowStreak, 1);
  assert.equal(slow, null);
});

test("idle recovery trials back off after failed promotions and cap", () => {
  assert.equal(getRecoveryTrialDelayMs(0), TV_RECOVERY_TRIAL_POLICY.initialDelayMs);
  assert.equal(getRecoveryTrialDelayMs(1), 20000);
  assert.equal(getRecoveryTrialDelayMs(2), 40000);
  assert.equal(getRecoveryTrialDelayMs(3), 80000);
  assert.equal(getRecoveryTrialDelayMs(4), 120000);
  assert.equal(getRecoveryTrialDelayMs(20), TV_RECOVERY_TRIAL_POLICY.maxDelayMs);
});

test("an idle recovery trial waits for a quiet, visible Home", () => {
  const ready = {
    route: "home",
    hidden: false,
    trailerPlaying: false,
    loading: false,
    nowMs: 100000,
    lastInputAt: 70000
  };
  assert.equal(shouldAttemptTvRecoveryTrial(ready), true);
  assert.equal(shouldAttemptTvRecoveryTrial({ ...ready, route: "detail" }), false);
  assert.equal(shouldAttemptTvRecoveryTrial({ ...ready, hidden: true }), false);
  assert.equal(shouldAttemptTvRecoveryTrial({ ...ready, ambientShowing: true }), false);
  assert.equal(shouldAttemptTvRecoveryTrial({ ...ready, trailerPlaying: true }), false);
  assert.equal(shouldAttemptTvRecoveryTrial({ ...ready, loading: true }), false);
  assert.equal(shouldAttemptTvRecoveryTrial({ ...ready, lastInputAt: 70001 }), false);
  assert.equal(shouldAttemptTvRecoveryTrial({ ...ready, lastInputAt: 0 }), true);
});

test("the last completed window keeps its samples for the demotion diagnostics", () => {
  const runWindow = (consecutiveSlowWindows) => {
    let clock = 60000;
    const queue = [];
    const monitor = createFramePaceMonitor({
      policy: {
        ...TV_FRAME_PACE_POLICY,
        warmupMs: 0,
        sampleKeys: 2,
        slowLostMs: 60,
        consecutiveSlowWindows
      },
      now: () => clock,
      requestFrame: (callback) => queue.push(callback)
    });
    for (let key = 0; key < (consecutiveSlowWindows > 1 ? 4 : 3); key += 1) {
      monitor.noteKey();
      while (queue.length) {
        clock += 45;
        queue.shift()(clock);
      }
    }
    return monitor.getStats();
  };

  const grouped = runWindow(2);
  assert.equal(grouped.samples.length, 0);
  assert.equal(grouped.lastSamples.length, 2);
  assert.ok(grouped.lastSamples.every((value) => value > 0));

  const sliding = runWindow(1);
  assert.equal(sliding.lastSamples.length, 2);
  assert.ok(sliding.lastSamples.every((value) => value > 0));
});

test("the demotion log and Console view include the frame-pace and Home context", () => {
  const screen = {
    isInitialHomeLoading: false,
    homeRenderFrame: 3,
    homeLazyImageHydrationSettleTimer: 7,
    homeLazyImageEvictTimer: 9
  };
  const activity = buildHomeActivitySnapshot(screen, { queued: 2, active: 1 });
  assert.deepEqual(activity, {
    initialLoad: false,
    render: true,
    hydration: true,
    eviction: true,
    artworkQueued: 2,
    artworkActive: 1
  });
  assert.equal(buildHomeActivitySnapshot(null), null);

  const stats = {
    windowsCompleted: 2,
    slowWindowStreak: 2,
    lastMedianMs: 94.4,
    lastSamples: [88, 94.6]
  };
  const context = formatFramePaceContext(stats, activity);
  assert.match(context, /windows=2/);
  assert.match(context, /slowStreak=2/);
  assert.match(context, /median=94ms/);
  assert.match(context, /samples=\[88, 95\]/);
  assert.match(context, /home initialLoad=no render=yes hydration=yes eviction=yes artwork=2q\/1a/);

  setFramePaceHomeActivityProvider(() => activity);
  const previousMonitor = globalThis.__NUVIO_FRAME_PACE__;
  globalThis.__NUVIO_FRAME_PACE__ = {
    getStats: () => ({ ...stats, samples: [31] })
  };
  recordFramePaceDemotion({ lostMs: 94, stats, homeActivity: activity });
  const view = getFramePaceStatsView();
  assert.match(view, /Frame pace: windows=2/);
  assert.match(view, /pending=\[31\]/);
  assert.match(view, /Last demotion \(94 ms lost per key\)/);
  assert.match(view, /samples=\[88, 95\]/);

  if (previousMonitor === undefined) {
    delete globalThis.__NUVIO_FRAME_PACE__;
  } else {
    globalThis.__NUVIO_FRAME_PACE__ = previousMonitor;
  }
  setFramePaceHomeActivityProvider(null);
});
