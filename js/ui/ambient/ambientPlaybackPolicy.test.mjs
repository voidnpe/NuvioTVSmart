import assert from "node:assert/strict";
import test from "node:test";
import { isAmbientTrailerPlaying } from "./ambientPlaybackPolicy.js";

const screenWith = (...nodes) => ({ container: { querySelectorAll: () => nodes } });
const video = (dataset = {}) => ({
  isConnected: true,
  tagName: "VIDEO",
  paused: false,
  ended: false,
  readyState: 4,
  dataset
});
const frame = (dataset) => ({ isConnected: true, tagName: "IFRAME", dataset });

test("a trailer on its first pass keeps Ambient Mode away", () => {
  assert.equal(isAmbientTrailerPlaying(screenWith(video())), true);
  assert.equal(isAmbientTrailerPlaying(screenWith(frame({ ambientTrailerPlaying: "true" }))), true);
});

test("a trailer that has looped no longer counts as playing", () => {
  assert.equal(isAmbientTrailerPlaying(screenWith(video({ ambientTrailerLooped: "true" }))), false);
  assert.equal(
    isAmbientTrailerPlaying(
      screenWith(frame({ ambientTrailerPlaying: "false", ambientTrailerLooped: "true" }))
    ),
    false
  );
});

test("each screen's trailer lists are looked up once and stay live", () => {
  const videos = [];
  const frames = [];
  let lookups = 0;
  const container = {
    // Live lists, as the DOM's: the same arrays change as trailers come and go.
    getElementsByClassName: (name) => {
      lookups += 1;
      return name === "home-inline-trailer-video" ? videos : frames;
    },
    querySelectorAll: () => assert.fail("no selector query on every tick")
  };
  const screen = { container };
  assert.equal(isAmbientTrailerPlaying(screen), false);
  videos.push(video());
  assert.equal(isAmbientTrailerPlaying(screen), true);
  videos.length = 0;
  frames.push(frame({ ambientTrailerPlaying: "true" }));
  assert.equal(isAmbientTrailerPlaying(screen), true);
  for (let tick = 0; tick < 10; tick += 1) isAmbientTrailerPlaying(screen);
  assert.equal(lookups, 2);
});
