import assert from "node:assert/strict";
import test from "node:test";

import { shouldShowNextEpisodeCard } from "../js/ui/screens/player/playerNextEpisodeRules.js";

// A 24-minute anime episode: the ending runs to 1408 s and a 12 s preview follows,
// shorter than the 1% end window (14.2 s) of the default threshold.
const episode = {
  durationSeconds: 1420,
  thresholdMode: "PERCENTAGE",
  thresholdPercent: 99,
  skipIntervals: [
    { type: "op", startTime: 24, endTime: 142, provider: "aniskip" },
    { type: "ed", startTime: 1300, endTime: 1408, provider: "aniskip" }
  ]
};

test("a short tail after the ending shows the card from the ending on", () => {
  const card = { ...episode, shortTailIsEnd: true };
  assert.equal(shouldShowNextEpisodeCard({ ...card, positionSeconds: 1299 }), false);
  assert.equal(shouldShowNextEpisodeCard({ ...card, positionSeconds: 1300 }), true);
  assert.equal(shouldShowNextEpisodeCard({ ...card, positionSeconds: 1415 }), true);
});

test("autoplay leaves a short tail to the real end, like Android", () => {
  for (const positionSeconds of [1300, 1408, 1415]) {
    assert.equal(shouldShowNextEpisodeCard({ ...episode, positionSeconds }), false);
  }
  // A C-part after the ending with a two-minute end window.
  const cPart = {
    durationSeconds: 1420,
    thresholdMode: "MINUTES_BEFORE_END",
    thresholdMinutesBeforeEnd: 2,
    skipIntervals: [{ type: "ed", startTime: 1300, endTime: 1360, provider: "aniskip" }]
  };
  assert.equal(shouldShowNextEpisodeCard({ ...cPart, positionSeconds: 1300 }), false);
  assert.equal(
    shouldShowNextEpisodeCard({ ...cPart, shortTailIsEnd: true, positionSeconds: 1300 }),
    true
  );
});

test("a long tail after the ending still waits for the end window", () => {
  const longTail = {
    ...episode,
    skipIntervals: [{ type: "ed", startTime: 1200, endTime: 1330, provider: "aniskip" }]
  };
  assert.equal(shouldShowNextEpisodeCard({ ...longTail, positionSeconds: 1340 }), false);
  assert.equal(shouldShowNextEpisodeCard({ ...longTail, positionSeconds: 1406 }), true);
});

test("an ending that reaches the end shows the card from its start", () => {
  const toTheEnd = {
    ...episode,
    skipIntervals: [{ type: "ed", startTime: 1323, endTime: 1418, provider: "aniskip" }]
  };
  assert.equal(shouldShowNextEpisodeCard({ ...toTheEnd, positionSeconds: 1323 }), true);
});
