import assert from "node:assert/strict";
import { test } from "node:test";

// A resumed HLS play used to load from the beginning and seek once playing,
// fetching the first segments twice (3.2 s more to the picture in the
// harness). hls.js now starts at the resume position and the player waits
// for it instead of seeking.

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { createPlayerControllerMethods13 } =
  await import("./playerControllerMethods-13-resolve-remote-media-source-type.js");
const { PlayerController } = await import("./playerController.js");
const { createPlayerScreenMethods31 } =
  await import("../../ui/screens/player/playerScreenMethods-31-seek-playback-seconds.js");

function hlsConfig({ start = 0, live = false } = {}) {
  return createPlayerControllerMethods13().buildHlsConfig.call(
    {
      requestedStartPositionSeconds: start,
      normalizePlaybackHeaders: () => ({}),
      isLivePlaybackItemType: () => live
    },
    {}
  );
}

test("hls.js starts a resumed play at its position, and live or fresh plays as before", () => {
  assert.equal(hlsConfig({ start: 38.5 }).startPosition, 38.5);
  assert.equal(hlsConfig().startPosition, -1);
  assert.equal(hlsConfig({ start: 38.5, live: true }).startPosition, -1);
});

function screen(restoreSeconds) {
  const seeks = [];
  const self = Object.assign(Object.create(createPlayerScreenMethods31()), {
    pendingPlaybackRestore: {
      timeSeconds: restoreSeconds,
      paused: false,
      attempts: 0,
      lastAttemptAt: 0
    },
    getPlaybackDurationSeconds: () => 5400,
    getPlaybackCurrentSeconds: () => 0,
    isTizenAvPlaySeekActive: () => false,
    seekPlaybackSeconds: (seconds) => {
      seeks.push(seconds);
      return true;
    }
  });
  return { self, seeks };
}

test("the first load starts at the resume position", () => {
  const loads = [];
  const handlers = new Map();
  class FakeHls {
    static Events = {
      ERROR: "e",
      MEDIA_ATTACHED: "ma",
      MANIFEST_LOADED: "ml",
      MANIFEST_PARSED: "mp",
      FRAG_BUFFERED: "fb",
      AUDIO_TRACKS_UPDATED: "a1",
      AUDIO_TRACK_SWITCHED: "a2",
      AUDIO_TRACK_LOADED: "a3"
    };
    static ErrorTypes = { NETWORK_ERROR: "n", MEDIA_ERROR: "m" };
    static isSupported() {
      return true;
    }
    on(event, handler) {
      handlers.set(event, handler);
    }
    attachMedia() {}
    loadSource() {}
    startLoad(position) {
      loads.push(position);
    }
    destroy() {}
  }
  globalThis.Hls = FakeHls;
  const controller = {
    video: { removeAttribute() {}, play: () => Promise.resolve() },
    hlsStartPositionSeconds: 0,
    canUseHlsJs: () => true,
    isPlaybackRequestActive: () => true,
    teardownHlsInstance() {},
    teardownDashInstance() {},
    buildHlsConfig() {
      this.hlsStartPositionSeconds = 38;
      return {};
    },
    emitVideoEvent() {},
    isExpectedPlayInterruption: () => false,
    handleNativePlayStartedUnderStartupGate() {},
    applyStartupAudioGateToVideo() {}
  };
  createPlayerControllerMethods13().playWithHlsJs.call(
    controller,
    "http://192.0.2.1/master.m3u8",
    {},
    1
  );
  handlers.get("mp")({}, {});
  assert.deepEqual(loads, [38]);
});

test("the player does not seek while hls.js is starting at the resume position", (t) => {
  const saved = {
    engine: PlayerController.playbackEngine,
    start: PlayerController.hlsStartPositionSeconds
  };
  t.after(() => {
    PlayerController.playbackEngine = saved.engine;
    PlayerController.hlsStartPositionSeconds = saved.start;
  });
  PlayerController.playbackEngine = "hls.js";
  PlayerController.hlsStartPositionSeconds = 38;
  const { self, seeks } = screen(38);
  self.attemptPendingPlaybackRestore({ force: true });
  assert.deepEqual(seeks, [], "no seek while hls.js gets there itself");
  assert.ok(self.pendingPlaybackRestore, "the restore stays pending until the position is reached");

  self.pendingPlaybackRestore.hlsStartWaitSince = Date.now() - 9000;
  self.attemptPendingPlaybackRestore({ force: true });
  assert.deepEqual(seeks, [38], "seeks after waiting too long, as before");

  PlayerController.hlsStartPositionSeconds = 0;
  const other = screen(38);
  other.self.attemptPendingPlaybackRestore({ force: true });
  assert.deepEqual(other.seeks, [38], "a play hls.js did not start there is seeked at once");
});
