import assert from "node:assert/strict";
import { test } from "node:test";

// Hidden controls are a full-screen overlay at opacity 0 over the video. The
// UI tick used to write their bar, times and clock every second anyway, and
// the bar animated its width: a layout and repaint per second for nothing.
// Now nothing in the bar is written while it is hidden, showing it writes it
// once (without animating from the stale value), and the bars move by
// transform.

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { PlayerController } = await import("../../../core/player/playerController.js");
const { createPlayerScreenMethods29 } =
  await import("./playerScreenMethods-29-sync-post-play-player-surface.js");
const { createPlayerScreenMethods31 } =
  await import("./playerScreenMethods-31-seek-playback-seconds.js");
const { createPlayerScreenMethods32 } = await import("./playerScreenMethods-32-update-ui-tick.js");
const { LivePlaybackWatchClock } = await import("./livePlaybackUi.js");

const writes = [];
globalThis.getComputedStyle = (element) => {
  writes.push(`${element.name}.flush`);
  return { transform: element.style.transform };
};

function node(name) {
  const classes = new Set();
  const style = {};
  const state = { text: "" };
  return {
    name,
    get textContent() {
      return state.text;
    },
    set textContent(value) {
      writes.push(`${name}.text=${value}`);
      state.text = value;
    },
    style: new Proxy(style, {
      set(target, key, value) {
        writes.push(`${name}.${String(key)}=${value}`);
        target[key] = value;
        return true;
      }
    }),
    setAttribute(key, value) {
      writes.push(`${name}@${key}=${value}`);
    },
    classList: {
      toggle(className, enabled) {
        if (classes.has(className) === Boolean(enabled)) return;
        writes.push(`${name}.${className}=${Boolean(enabled)}`);
        enabled ? classes.add(className) : classes.delete(className);
      },
      contains: (className) => classes.has(className)
    }
  };
}

Object.assign(PlayerController, {
  isPlaying: true,
  video: { duration: 3600 },
  hlsInstance: null,
  dashInstance: null,
  isUsingAvPlay: () => false
});

function player() {
  let position = 600;
  const screen = {
    ...createPlayerScreenMethods29(),
    ...createPlayerScreenMethods31(),
    ...createPlayerScreenMethods32(),
    params: { itemType: "movie" },
    liveWatchClock: new LivePlaybackWatchClock(),
    controlsVisible: false,
    hasPresentedPlaybackFrame: true,
    lastUiTickState: {},
    uiRefs: {
      controlsOverlay: node("overlay"),
      progressShell: node("shell"),
      progressFill: node("fill"),
      progressFillClip: node("clip"),
      progressBuffered: node("buffered"),
      timeLabel: node("time"),
      clock: node("clock"),
      endsAt: node("endsAt"),
      seekOverlay: node("seekOverlay"),
      seekDirection: node("seekDirection"),
      seekPreview: node("seekPreview"),
      seekFill: node("seekFill")
    },
    advance(seconds) {
      position += seconds;
    },
    getPlaybackCurrentSeconds: () => position,
    getPlaybackDisplayCurrentSeconds: () => position,
    getPlaybackDisplayDurationSeconds: () => 3600,
    getPlaybackDurationSeconds: () => 3600,
    getPlaybackBufferedSeconds: () => position + 30,
    getPlaybackSpeed: () => 1,
    isBufferingForPauseOverlay: () => false,
    isExternalFrameMode: () => false,
    isDialogOpen: () => false
  };
  for (const method of [
    "ensureNextEpisodeStreamsPrefetch",
    "shouldShowNextEpisodeCard",
    "refreshLoadingOverlayProgress",
    "updateActiveSkipInterval",
    "updateSkipIntroCountdown",
    "evaluatePostPlayRecommendation",
    "syncSkipIntroButtonProgress",
    "renderSkipIntroButton",
    "syncPlayerOverlayLayoutState",
    "renderBitmapSubtitleAtCurrentTime",
    "maybeAutoplayNextEpisode",
    "syncPauseOverlayState",
    "renderNextEpisodeCard",
    "renderControlButtons",
    "resetControlsAutoHide",
    "clearControlsAutoHide",
    "focusPlayerRootForHiddenControls"
  ])
    screen[method] = () => {};
  return screen;
}

const barWrites = () =>
  writes.filter((entry) => /^(fill|clip|buffered|time|clock|endsAt|shell)[.@]/.test(entry));

test("hidden controls get no writes from the UI tick", () => {
  const screen = player();
  writes.length = 0;
  for (let second = 0; second < 5; second += 1) {
    screen.advance(1);
    screen.updateUiTick();
  }
  assert.deepEqual(barWrites(), []);
  assert.ok(screen.lastUiTickState.clockText, "the clock is still kept for the pause overlay");
});

test("showing the controls writes the bar once, at once, then the tick keeps it current", () => {
  const screen = player();
  screen.updateUiTick();
  screen.advance(90);
  screen.updateUiTick();
  writes.length = 0;

  screen.setControlsVisible(true);
  const shown = barWrites();
  const fillWrites = shown.filter((entry) => /^(fill|clip)\./.test(entry));
  assert.deepEqual(fillWrites, [
    "clip.transition=none",
    "clip.transform=translateX(-80.83%)",
    "clip.flush",
    "clip.transition=",
    "fill.transition=none",
    "fill.transform=translateX(80.83%) scaleX(0.1917)",
    "fill.flush",
    "fill.transition="
  ]);
  assert.ok(shown.includes("buffered.transform=translateX(-80%)"));
  assert.ok(shown.includes("time.text=11:30 / 1:00:00"));
  assert.ok(shown.some((entry) => entry.startsWith("clock.text=")));
  assert.ok(shown.some((entry) => entry.startsWith("endsAt.text=")));
  assert.ok(!shown.some((entry) => entry.includes("width")), "no width is animated");

  writes.length = 0;
  screen.advance(1);
  screen.updateUiTick();
  assert.deepEqual(
    barWrites().filter((entry) => /^(fill|clip)\./.test(entry)),
    ["clip.transform=translateX(-80.81%)", "fill.transform=translateX(80.81%) scaleX(0.1919)"],
    "a visible bar moves by transform, animated by the stylesheet"
  );
});

test("a seek with hidden controls still draws the seek overlay", () => {
  const screen = player();
  writes.length = 0;
  screen.isSeekBarAvailable = () => true;
  screen.beginSeekPreview(1, false, true);
  assert.ok(writes.some((entry) => entry.startsWith("seekFill.width=")));
  assert.ok(writes.some((entry) => entry.startsWith("seekPreview.text=")));
  assert.deepEqual(barWrites(), []);
});
