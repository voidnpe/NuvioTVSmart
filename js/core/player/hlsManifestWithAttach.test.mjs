import assert from "node:assert/strict";
import { test } from "node:test";

// The playlists used to be requested from MEDIA_ATTACHED, that is once the
// MediaSource had opened. That waits for the main thread, which is drawing the
// player at that moment: 590-760 ms in a TV-speed harness with nothing loading.
// hls.js takes the source before the media is ready and holds the segments.

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { createPlayerControllerMethods13 } =
  await import("./playerControllerMethods-13-resolve-remote-media-source-type.js");

function startPlayback({ loadSource } = {}) {
  const calls = [];
  const handlers = new Map();
  class FakeHls {
    static Events = {
      ERROR: "error",
      MEDIA_ATTACHED: "mediaAttached",
      MANIFEST_LOADED: "manifestLoaded",
      MANIFEST_PARSED: "manifestParsed",
      FRAG_BUFFERED: "fragBuffered"
    };
    static ErrorTypes = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError" };
    static isSupported() {
      return true;
    }
    on(event, handler) {
      handlers.set(event, handler);
    }
    attachMedia() {
      calls.push("attachMedia");
    }
    loadSource(url) {
      calls.push(`loadSource ${url}`);
      loadSource?.();
    }
    startLoad() {
      calls.push("startLoad");
    }
    recoverMediaError() {
      // As hls.js: detach, attach the same element again and resume loading
      // at the current time, without the source being given again.
      calls.push("recoverMediaError");
      handlers.get(FakeHls.Events.MEDIA_ATTACHED)?.();
    }
    destroy() {}
  }
  globalThis.Hls = FakeHls;
  const controller = {
    video: { removeAttribute() {}, play: () => Promise.resolve() },
    events: [],
    lastPlaybackErrorCode: 0,
    canUseHlsJs: () => true,
    isPlaybackRequestActive: () => true,
    teardownHlsInstance() {},
    teardownDashInstance() {},
    buildHlsConfig: () => ({}),
    captureHlsErrorDiagnostic() {},
    emitVideoEvent(name, detail) {
      this.events.push({ name, detail });
    },
    isExpectedPlayInterruption: () => false,
    handleNativePlayStartedUnderStartupGate() {},
    applyStartupAudioGateToVideo() {}
  };
  const started = createPlayerControllerMethods13().playWithHlsJs.call(
    controller,
    "http://192.0.2.10/master.m3u8",
    {},
    1
  );
  return {
    started,
    calls,
    handlers,
    controller,
    Events: FakeHls.Events,
    ErrorTypes: FakeHls.ErrorTypes
  };
}

test("the playlists are requested with the attach, not after the media source opened", () => {
  const { started, calls, handlers, Events } = startPlayback();
  assert.equal(started, true);
  assert.deepEqual(calls, ["attachMedia", "loadSource http://192.0.2.10/master.m3u8"]);

  // The media source opening later must not load the source a second time.
  handlers.get(Events.MEDIA_ATTACHED)?.();
  assert.equal(calls.filter((call) => call.startsWith("loadSource")).length, 1);

  // Segments still start from the parsed manifest, as before.
  handlers.get(Events.MANIFEST_PARSED)();
  assert.equal(calls.at(-1), "startLoad");
});

test("a source hls.js refuses is still reported as an attach error", () => {
  const { started, controller } = startPlayback({
    loadSource: () => {
      throw new Error("bad source");
    }
  });
  assert.equal(started, true);
  assert.equal(controller.lastPlaybackErrorCode, 4);
  assert.deepEqual(
    controller.events.map((entry) => [
      entry.name,
      entry.detail.hlsErrorType,
      entry.detail.hlsErrorDetails
    ]),
    [["error", "attach", "bad source"]]
  );
});

test("recovering from a media error re-attaches without reloading the manifest", () => {
  // The old MEDIA_ATTACHED handler ran again on the re-attach and loaded the
  // source a second time: the manifest was fetched again and playback
  // restarted from the manifest instead of where hls.js resumes it.
  const { calls, handlers, controller, Events, ErrorTypes } = startPlayback();
  handlers.get(Events.MANIFEST_PARSED)();
  controller.video.currentTime = 9;

  handlers.get(Events.ERROR)(
    {},
    { fatal: true, type: ErrorTypes.MEDIA_ERROR, details: "bufferAppendError" }
  );

  assert.deepEqual(calls, [
    "attachMedia",
    "loadSource http://192.0.2.10/master.m3u8",
    "startLoad",
    "recoverMediaError"
  ]);
  assert.deepEqual(controller.events, []);
});
