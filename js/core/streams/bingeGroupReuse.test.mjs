import assert from "node:assert/strict";
import test from "node:test";
import { chooseStreamToAutoPlay, rememberedBingeGroup } from "./bingeGroupReuse.js";

const reuse = {
  streamAutoPlayMode: "MANUAL",
  streamAutoPlayPreferBingeGroupForNextEpisode: true,
  streamAutoPlayReuseBingeGroup: true
};
const stream = (id, bingeGroup, extra = {}) => ({
  id,
  addonName: "Addon",
  url: `https://example.test/${id}`,
  behaviorHints: { bingeGroup, ...(extra.filename ? { filename: extra.filename } : {}) },
  ...(extra.infoHash ? { infoHash: extra.infoHash } : {})
});
const idOf = (selected) => selected?.id || null;

test("the remembered group needs both Prefer and Reuse Binge Group", () => {
  const saved = { bingeGroup: " group-a " };
  assert.equal(rememberedBingeGroup(reuse, saved), "group-a");
  assert.equal(rememberedBingeGroup({ ...reuse, streamAutoPlayReuseBingeGroup: false }, saved), "");
  assert.equal(
    rememberedBingeGroup({ ...reuse, streamAutoPlayPreferBingeGroupForNextEpisode: false }, saved),
    ""
  );
  assert.equal(rememberedBingeGroup(reuse, { bingeGroup: null }), "");
});

test("a stream of the remembered group plays before the search settles, also in Manual mode", () => {
  const streams = [stream("other", "group-b"), stream("same", "group-a")];
  const selected = chooseStreamToAutoPlay(streams, {
    settings: reuse,
    saved: { bingeGroup: "group-a" }
  });
  assert.equal(idOf(selected), "same");
});

test("within the group the same file moved to this episode wins, then the same info hash", () => {
  const saved = { bingeGroup: "group-a", filename: "Show.S01E02.1080p.mkv", infoHash: "abc" };
  const byFile = chooseStreamToAutoPlay(
    [
      stream("first", "group-a"),
      stream("hash", "group-a", { infoHash: "ABC" }),
      stream("file", "group-a", { filename: "show.s01e03.1080p.mkv" })
    ],
    { settings: reuse, saved, season: 1, episode: 3 }
  );
  assert.equal(idOf(byFile), "file");
  const byHash = chooseStreamToAutoPlay(
    [stream("first", "group-a"), stream("hash", "group-a", { infoHash: "ABC" })],
    {
      settings: reuse,
      saved,
      season: 1,
      episode: 3
    }
  );
  assert.equal(idOf(byHash), "hash");
});

test("without a match the normal rules wait for the search to settle", () => {
  const streams = [stream("first", "group-b")];
  const saved = { bingeGroup: "group-a" };
  assert.equal(chooseStreamToAutoPlay(streams, { settings: reuse, saved, settled: true }), null);
  const firstStream = { ...reuse, streamAutoPlayMode: "FIRST_STREAM" };
  // A faster source must not win while the remembered one may still answer.
  assert.equal(chooseStreamToAutoPlay(streams, { settings: firstStream, saved }), null);
  assert.equal(
    idOf(chooseStreamToAutoPlay(streams, { settings: firstStream, saved, settled: true })),
    "first"
  );
});

test("with Reuse Binge Group off the remembered group is ignored", () => {
  const settings = { ...reuse, streamAutoPlayReuseBingeGroup: false };
  const streams = [stream("first", "group-b"), stream("same", "group-a")];
  const saved = { bingeGroup: "group-a" };
  assert.equal(chooseStreamToAutoPlay(streams, { settings, saved, settled: true }), null);
  const firstStream = { ...settings, streamAutoPlayMode: "FIRST_STREAM" };
  assert.equal(
    idOf(chooseStreamToAutoPlay(streams, { settings: firstStream, saved, settled: true })),
    "first"
  );
});

test("once the list shows only the normal rules may pick, when the search settles", () => {
  const streams = [stream("other", "group-b"), stream("same", "group-a")];
  const options = { saved: { bingeGroup: "group-a" }, listShown: true };
  assert.equal(chooseStreamToAutoPlay(streams, { ...options, settings: reuse }), null);
  assert.equal(
    chooseStreamToAutoPlay(streams, { ...options, settings: reuse, settled: true }),
    null
  );
  const firstStream = { ...reuse, streamAutoPlayMode: "FIRST_STREAM" };
  assert.equal(chooseStreamToAutoPlay(streams, { ...options, settings: firstStream }), null);
  assert.equal(
    idOf(chooseStreamToAutoPlay(streams, { ...options, settings: firstStream, settled: true })),
    "same"
  );
});
