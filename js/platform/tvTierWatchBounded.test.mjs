import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  TV_FRAME_PACE_POLICY,
  createFramePaceMonitor,
  readMeasuredTvTier,
  readMeasuredTvVerdict,
  storeMeasuredTvTier
} from "./tvAdaptiveTier.js";

// Watching the frame pace runs a requestAnimationFrame loop after each key,
// which makes those frames main-thread frames. Once a build has a verdict on
// a TV, slow or fast, the watch stops for good.

function drive(policy, frameMs, keys) {
  let clock = 0;
  const queue = [];
  let frameRequests = 0;
  const verdicts = [];
  const monitor = createFramePaceMonitor({
    policy,
    now: () => clock,
    requestFrame: (callback) => {
      frameRequests += 1;
      queue.push(callback);
    },
    onSlow: (typical) => verdicts.push(["slow", typical]),
    onFast: (typical) => verdicts.push(["fast", typical])
  });
  clock += policy.warmupMs + 1;
  const requestsAtKey = [];
  for (let key = 0; key < keys; key += 1) {
    monitor.noteKey();
    while (queue.length) {
      clock += frameMs;
      queue.shift()();
    }
    requestsAtKey.push(frameRequests);
  }
  return { verdicts, requestsAtKey };
}

const modernTizen = { ...TV_FRAME_PACE_POLICY, slowLostMs: 90, consecutiveSlowWindows: 2 };

test("a smooth TV gets a fast verdict after two smooth windows, then no more frame loops", () => {
  const { verdicts, requestsAtKey } = drive(modernTizen, 16.7, 40);
  assert.deepEqual(
    verdicts.map(([kind]) => kind),
    ["fast"]
  );
  const afterVerdict = requestsAtKey.slice(2 * modernTizen.sampleKeys);
  assert.equal(new Set(afterVerdict).size, 1, "keys after the verdict start no frame loop");
});

test("a slow TV still gets its slow verdict, and is then left alone too", () => {
  const { verdicts, requestsAtKey } = drive(modernTizen, 60, 40);
  assert.deepEqual(
    verdicts.map(([kind]) => kind),
    ["slow"]
  );
  assert.equal(new Set(requestsAtKey.slice(2 * modernTizen.sampleKeys)).size, 1);
});

test("the default policy decides after its first full window either way", () => {
  assert.deepEqual(
    drive(TV_FRAME_PACE_POLICY, 16.7, 30).verdicts.map(([kind]) => kind),
    ["fast"]
  );
  assert.deepEqual(
    drive(TV_FRAME_PACE_POLICY, 60, 30).verdicts.map(([kind]) => kind),
    ["slow"]
  );
});

test("a stored verdict is read per build; only a slow one changes the tier", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
  storeMeasuredTvTier({ tier: "full", appVersion: "1.5.211" }, storage);
  assert.equal(readMeasuredTvVerdict("1.5.211", storage), "full");
  assert.equal(readMeasuredTvVerdict("1.5.212", storage), null, "a new build is measured again");
  assert.equal(readMeasuredTvTier("1.5.211", storage), null);
  storeMeasuredTvTier({ tier: "constrained", appVersion: "1.5.211" }, storage);
  assert.equal(readMeasuredTvVerdict("1.5.211", storage), "constrained");
  assert.equal(readMeasuredTvTier("1.5.211", storage), "constrained");
});

test("the app does not watch a build that already has a verdict, and stores a fast one", async () => {
  const app = await readFile(new URL("../app.js", import.meta.url), "utf8");
  const watch = app.slice(app.indexOf("function watchTvFramePace()"));
  assert.match(watch, /if \(readMeasuredTvVerdict\(APP_VERSION\)\) \{\s*return;/);
  assert.match(
    watch,
    /onFast: \(lostMs\) => \{\s*detachListener\(\);\s*storeMeasuredTvTier\(\{ tier: "full"/
  );
});
