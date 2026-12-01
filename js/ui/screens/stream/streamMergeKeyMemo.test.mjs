import assert from "node:assert/strict";
import { test } from "node:test";

// Every source that answers merges into the whole list, and the list is keyed
// again for the virtual rows: with thousands of streams the key of each one
// was rebuilt a dozen times per load (176-197 ms per load in a TV-speed
// harness, 16-59 ms once remembered per item).

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { streamMergeKey } = await import("./streamScreenHelpers-01-stream-badge-limit.js");
const { mergeStreamItems } = await import("./streamScreenHelpers-02-flatten-streams.js");

const torrent = (n, extra = {}) => ({
  id: `t-${n}`,
  addonName: "Torrents",
  infoHash: `hash${n}`,
  fileIdx: n,
  behaviorHints: { filename: `file ${n}.mkv` },
  ...extra
});
const direct = (n, extra = {}) => ({
  id: `d-${n}`,
  addonName: "Direct",
  url: `https://example.test/${n}.mp4`,
  ...extra
});
const fresh = (items) => JSON.parse(JSON.stringify(items));

test("an item keeps the key it had, without being read again", () => {
  let reads = 0;
  const item = {
    addonName: "Direct",
    get url() {
      reads += 1;
      return "https://example.test/a.mp4";
    }
  };
  const key = streamMergeKey(item);
  const readsForOneKey = reads;
  assert.equal(key, "Direct::https://example.test/a.mp4::::::");
  assert.equal(streamMergeKey(item), key);
  assert.equal(reads, readsForOneKey);
  assert.equal(streamMergeKey(torrent(1)), "debrid::Torrents::::hash1::1::file 1.mkv::");
  assert.equal(streamMergeKey({}), "");
  assert.equal(streamMergeKey(), "");
});

test("a stream replaced by a copy is keyed from the copy", () => {
  const item = direct(1);
  const before = streamMergeKey(item);
  // Debrid preparation replaces a stream with a copy that carries its cache
  // status, which is part of the key.
  const prepared = { ...item, debridCacheStatus: { providerId: "torbox", cached: true } };
  assert.notEqual(streamMergeKey(prepared), before);
  assert.equal(streamMergeKey(prepared), streamMergeKey(fresh(prepared)));
  assert.equal(streamMergeKey(item), before);
});

test("merging source after source gives the list fresh items give", () => {
  const chunks = [
    [torrent(1), torrent(2), direct(1)],
    [direct(1, { title: "again" }), torrent(3), direct(2)],
    [torrent(2, { name: "late duplicate" }), direct(3)]
  ];
  let remembered = [];
  let reference = [];
  chunks.forEach((chunk, index) => {
    remembered = mergeStreamItems(remembered, mergeStreamItems([], chunk));
    reference = mergeStreamItems(fresh(reference), mergeStreamItems([], fresh(chunk)));
    if (index === 0) {
      // A stream replaced between two sources, as debrid preparation does.
      const replace = (list) =>
        list.map((item) =>
          item.id === "t-2" ? { ...item, debridCacheStatus: { providerId: "torbox" } } : item
        );
      remembered = replace(remembered);
      reference = replace(reference);
    }
    assert.deepEqual(fresh(remembered), fresh(reference));
    assert.deepEqual(remembered.map(streamMergeKey), fresh(reference).map(streamMergeKey));
  });
  assert.deepEqual(
    remembered.map((item) => item.id),
    ["t-1", "t-2", "d-1", "t-3", "d-2", "t-2", "d-3"]
  );
});
