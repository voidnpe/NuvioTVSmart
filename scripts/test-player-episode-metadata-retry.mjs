import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(
  new URL("../js/ui/screens/player/playerScreenMethods-02-get-post-play-state.js", import.meta.url),
  "utf8"
);

function playerWithMeta(answers) {
  const timers = [];
  let calls = 0;
  const internals = {
    metaRepository: {
      getMetaFromAllAddons: async () => {
        const answer = answers[Math.min(calls, answers.length - 1)];
        calls += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      }
    },
    Router: { getCurrent: () => "player" },
    normalizePlayerEpisodeMetadata: (videos) => videos,
    normalizeItemType: (value) => String(value || "movie"),
    isSeriesItemType: (value) => value === "series"
  };
  const context = vm.createContext({
    internals,
    console: { warn() {} },
    setTimeout: (callback, delay) => timers.push({ callback, delay }),
    clearTimeout() {}
  });
  const strip = (code) => code.replace(/^import .*$/gm, "").replace(/^export /gm, "");
  vm.runInContext(`${strip(source)}\nthis.methods = createPlayerScreenMethods02();`, context);
  const player = {
    ...context.methods,
    params: { itemId: "tt1", itemType: "series" },
    episodes: [],
    postPlayEpisodeMetadataResolved: false,
    isExternalFrameMode: () => false,
    isActiveMountToken: () => true,
    evaluatePostPlayRecommendation() {}
  };
  return { player, timers, calls: () => calls };
}

const EPISODES = { status: "success", data: { videos: [{ id: "tt1:1:1" }, { id: "tt1:1:2" }] } };

test("a failed episode list load is tried again", async () => {
  const { player, timers, calls } = playerWithMeta([
    new Error("timeout"),
    { status: "error" },
    EPISODES
  ]);
  await player.loadPostPlayEpisodeMetadata("mount");
  assert.equal(player.episodes.length, 0);
  await timers.shift().callback();
  await new Promise((resolve) => setImmediate(resolve));
  await timers.shift().callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls(), 3);
  assert.equal(player.episodes.length, 2);
  assert.equal(player.postPlayEpisodeMetadataResolved, true);
});

test("retries stop after three attempts", async () => {
  const { player, timers, calls } = playerWithMeta([new Error("down")]);
  await player.loadPostPlayEpisodeMetadata("mount");
  while (timers.length) {
    await timers.shift().callback();
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(calls(), 3);
});
