// The model year says which engine a TV has, not how fast its board is: a 2023
// entry-level set gets the full effect set and cannot hold it. This measures
// what the TV actually delivers after each D-pad press and, when it falls
// behind, moves it to the constrained profile from its next launch on.
const STORAGE_KEY = "nuvio.tvMeasuredTier";
// Test hook: "full" or "constrained" pins the tier whatever the TV reports.
const FORCED_TIER_KEY = "nuvio.debug.forceTvTier";

export const TV_FRAME_PACE_POLICY = Object.freeze({
  // One sample is the time lost to late frames in this window after a key.
  windowMs: 350,
  sampleKeys: 12,
  frameMs: 16.7,
  lateFrameMs: 25,
  // Measured with every effect on: a 2025 OLED loses about 33 ms of each
  // window, a 2019 entry-level set 75 to 120 ms (up to a third of every
  // animation). The limit sits between the two.
  slowLostMs: 60,
  consecutiveSlowWindows: 1,
  // Startup renders and first-run network work are not the steady state.
  warmupMs: 20000
});

function readStorage(storage, key) {
  try {
    return storage?.getItem?.(key) ?? null;
  } catch (_error) {
    return null;
  }
}

export function readForcedTvTier(storage = globalThis.localStorage) {
  const value = readStorage(storage, FORCED_TIER_KEY);
  return value === "full" || value === "constrained" ? value : null;
}

/** "constrained" when this TV was measured slow on this app version, else null. */
export function readMeasuredTvTier(appVersion = "", storage = globalThis.localStorage) {
  try {
    const stored = JSON.parse(readStorage(storage, STORAGE_KEY) || "null");
    // A new build may be lighter: let it be measured again.
    return stored?.tier === "constrained" && stored.appVersion === String(appVersion)
      ? "constrained"
      : null;
  } catch (_error) {
    return null;
  }
}

/** The stored verdict for this app version: "full", "constrained" or null. */
export function readMeasuredTvVerdict(appVersion = "", storage = globalThis.localStorage) {
  try {
    const stored = JSON.parse(readStorage(storage, STORAGE_KEY) || "null");
    return (stored?.tier === "full" || stored?.tier === "constrained") &&
      stored.appVersion === String(appVersion)
      ? stored.tier
      : null;
  } catch (_error) {
    return null;
  }
}

/** The stored verdict of any app version, { tier, lostMs }, or null. */
export function readStoredTvVerdict(storage = globalThis.localStorage) {
  try {
    const stored = JSON.parse(readStorage(storage, STORAGE_KEY) || "null");
    return stored?.tier === "full" || stored?.tier === "constrained"
      ? { tier: stored.tier, lostMs: Number(stored.lostMs) || 0 }
      : null;
  } catch (_error) {
    return null;
  }
}

export function storeMeasuredTvTier(
  { tier, appVersion = "", lostMs = 0 },
  storage = globalThis.localStorage
) {
  try {
    storage?.setItem?.(
      STORAGE_KEY,
      JSON.stringify({ tier, appVersion: String(appVersion), lostMs, at: Date.now() })
    );
  } catch (_error) {
    // Without storage the TV is simply measured again next launch.
  }
}

export function median(values) {
  const sorted = values.slice().sort((left, right) => left - right);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

// onSlow(typical) when the TV falls behind; onFast(typical) after as many
// smooth windows in a row as a slow verdict needs; onUndecided() when the probes
// of this launch ran out without one window measured. Either way the monitor is
// done and later keys start no frame loop.
export function createFramePaceMonitor({
  onSlow,
  onFast,
  onUndecided,
  policy = TV_FRAME_PACE_POLICY,
  now = () => globalThis.performance.now(),
  requestFrame = (callback) => globalThis.requestAnimationFrame(callback),
  shouldSample = null
} = {}) {
  const startedAt = now();
  const samples = [];
  let sampling = false;
  let reported = false;
  let slowWindowStreak = 0;
  let smoothWindowStreak = 0;
  let windowsCompleted = 0;
  let lastMedianMs = 0;
  // Every probe is a frame loop of windowMs. A probe that a burst of keys
  // interrupts gives no sample: the burst's own frames would read as a slow
  // TV. With quick keys the windows might then never fill, so after maxProbes
  // the monitor decides on the windows it has, or reports it has none.
  const requiredWindows = Math.max(1, Number(policy.consecutiveSlowWindows || 1));
  const maxProbes = Number(policy.maxProbes || 2 * policy.sampleKeys * requiredWindows);
  const windowMedians = [];
  let probes = 0;

  return {
    samples,
    getStats: () => ({
      probes,
      windowsCompleted,
      slowWindowStreak,
      lastMedianMs,
      samples: samples.slice()
    }),
    // Call on every key press. Presses that arrive while a window is open
    // (held keys) are covered by that window.
    noteKey() {
      if (reported || sampling || probes >= maxProbes || now() - startedAt < policy.warmupMs) {
        return;
      }
      if (typeof shouldSample === "function" && !shouldSample()) {
        return;
      }
      sampling = true;
      probes += 1;
      const keyAt = now();
      let lastFrameAt = keyAt;
      let lostMs = 0;
      const giveUp = () => {
        if (probes < maxProbes || reported) return;
        reported = true;
        if (!windowMedians.length) {
          onUndecided?.();
          return;
        }
        const typical = median(windowMedians);
        if (typical > policy.slowLostMs) onSlow?.(typical);
        else onFast?.(typical);
      };
      const onFrame = () => {
        const frameAt = now();
        const interval = frameAt - lastFrameAt;
        lastFrameAt = frameAt;
        if (globalThis.document?.hidden || interval > 1000) {
          sampling = false;
          giveUp();
          return;
        }
        if (interval > policy.lateFrameMs) {
          lostMs += interval - policy.frameMs;
        }
        if (frameAt - keyAt < policy.windowMs) {
          requestFrame(onFrame);
          return;
        }
        sampling = false;
        if (typeof shouldSample === "function" && !shouldSample()) {
          giveUp();
          return;
        }
        samples.push(lostMs);
        const requiredSlowWindows = Math.max(1, Number(policy.consecutiveSlowWindows || 1));
        if (requiredSlowWindows > 1) {
          if (samples.length >= policy.sampleKeys) {
            const typical = median(samples);
            windowsCompleted += 1;
            lastMedianMs = typical;
            windowMedians.push(typical);
            samples.length = 0;
            if (typical > policy.slowLostMs) {
              slowWindowStreak += 1;
              if (slowWindowStreak >= requiredSlowWindows) {
                reported = true;
                onSlow?.(typical);
              }
              smoothWindowStreak = 0;
            } else {
              slowWindowStreak = 0;
              smoothWindowStreak += 1;
              // As many smooth windows in a row as a slow verdict needs.
              if (smoothWindowStreak >= requiredSlowWindows) {
                reported = true;
                onFast?.(typical);
              }
            }
          }
        } else {
          if (samples.length > policy.sampleKeys) {
            samples.shift();
          }
          if (samples.length >= policy.sampleKeys) {
            const typical = median(samples);
            windowsCompleted += 1;
            lastMedianMs = typical;
            reported = true;
            if (typical > policy.slowLostMs) {
              onSlow?.(typical);
            } else {
              onFast?.(typical);
            }
          }
        }
        giveUp();
      };
      requestFrame(onFrame);
    }
  };
}
