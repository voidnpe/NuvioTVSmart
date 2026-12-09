import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseStreamToAutoPlay,
  rememberedBingeGroup,
  rememberedSourceAnswered
} from "./bingeGroupReuse.js";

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
  // The auto-play timeout alone does not pass over a remembered source that
  // is still answering (plugins are often slower than the timeout).
  assert.equal(
    chooseStreamToAutoPlay(streams, { settings: firstStream, saved, settled: true }),
    null
  );
  assert.equal(
    idOf(
      chooseStreamToAutoPlay(streams, {
        settings: firstStream,
        saved,
        settled: true,
        groupSettled: true
      })
    ),
    "first"
  );
});

test("the remembered source has answered once it reports, also with nothing", () => {
  const addon = { bingeGroup: "group-a", addonName: "Torrentio" };
  const chips = [{ name: "Torrentio" }, { name: "S4Me" }];
  assert.equal(rememberedSourceAnswered(addon, [], chips), false);
  assert.equal(rememberedSourceAnswered(addon, [{ addonName: "Other" }], chips), false);
  assert.equal(rememberedSourceAnswered(addon, [{ addonName: "Torrentio" }], chips), true);
  // With "group by repository" a sibling scraper shares the name: only the
  // remembered scraper, or the end of the plugin search, counts.
  const plugin = { bingeGroup: "local-plugin-unity|1080p", addonName: "S4Me" };
  assert.equal(rememberedSourceAnswered(plugin, [{ scraperId: "world" }], chips), false);
  assert.equal(rememberedSourceAnswered(plugin, [{ scraperId: "unity" }], chips), true);
  assert.equal(rememberedSourceAnswered(plugin, [{ allPlugins: true }], chips), true);
  // A source without a chip once sources report is no longer installed.
  const removed = { bingeGroup: "group-a", addonName: "Removed" };
  assert.equal(rememberedSourceAnswered(removed, [], chips), false);
  assert.equal(rememberedSourceAnswered(removed, [{ addonName: "Other" }], chips), true);
  // Saved before the source name was kept: unknown.
  assert.equal(rememberedSourceAnswered({ bingeGroup: "group-a" }, [{ addonName: "X" }]), null);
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
