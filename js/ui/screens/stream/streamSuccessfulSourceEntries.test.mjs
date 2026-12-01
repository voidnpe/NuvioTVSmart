import assert from "node:assert/strict";
import { test } from "node:test";

// When a search ends, every listed stream's source name is marked as answered.
// Each name was looked up in the stream list again: with 3204 streams from ten
// sources that was 127 ms of a 234 ms freeze in a TV-speed harness, at the
// moment the last source arrives.

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { successfulSourceEntries } =
  await import("./streamScreenHelpers-03-render-image-badge-chip.js");

// What the stream screen did inline before, one lookup per given name.
function entriesOneByOne(names, streams) {
  return names
    .map((entry) => {
      if (entry && typeof entry === "object") {
        return {
          name: String(entry.name || entry.addonName || "").trim(),
          logo: String(entry.logo || entry.addonLogo || ""),
          orderIndex: Number(entry.orderIndex ?? entry.addonOrderIndex)
        };
      }
      const name = String(entry || "").trim();
      const existingStream = streams.find((stream) => stream.addonName === name);
      return { name, logo: "", orderIndex: Number(existingStream?.addonOrderIndex) };
    })
    .filter((entry) => entry.name);
}

const streams = [
  ...Array.from({ length: 40 }, (_, index) => ({
    id: `a-${index}`,
    addonName: "Alpha",
    addonOrderIndex: 2
  })),
  ...Array.from({ length: 30 }, (_, index) => ({
    id: `b-${index}`,
    addonName: "Beta",
    addonOrderIndex: 0
  })),
  ...Array.from({ length: 5 }, (_, index) => ({ id: `p-${index}`, addonName: "Plugin" }))
];

test("one name per stream gives the entries the one-by-one lookup gave", () => {
  const names = [
    ...streams.map((stream) => stream.addonName),
    "",
    null,
    " Beta ",
    "Unlisted",
    "Unlisted"
  ];
  const entries = successfulSourceEntries(names, streams, {});
  assert.deepEqual(entries, entriesOneByOne(names, streams));
  assert.equal(entries.length, streams.length + 3);
  assert.deepEqual(entries.at(-3), { name: "Beta", logo: "", orderIndex: 0 });
  assert.ok(Number.isNaN(entries.at(-1).orderIndex));
});

test("chunk groups pass through as before", () => {
  const groups = [
    { name: "Alpha", logo: "", orderIndex: 2 },
    { addonName: " Gamma ", addonOrderIndex: 7 },
    { name: "" }
  ];
  assert.deepEqual(successfulSourceEntries(groups, streams, {}), entriesOneByOne(groups, streams));
});

test("the stream list is searched once per distinct name", () => {
  let searches = 0;
  const counted = Object.assign([...streams], {
    find(...args) {
      searches += 1;
      return Array.prototype.find.apply(this, args);
    }
  });
  successfulSourceEntries(
    streams.map((stream) => stream.addonName),
    counted,
    {}
  );
  assert.equal(searches, 3);
});
