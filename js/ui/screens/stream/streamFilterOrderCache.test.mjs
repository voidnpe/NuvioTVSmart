import assert from "node:assert/strict";
import test from "node:test";

const storageMap = new Map();
globalThis.localStorage = {
  getItem: (key) => (storageMap.has(String(key)) ? storageMap.get(String(key)) : null),
  setItem: (key, value) => storageMap.set(String(key), String(value)),
  removeItem: (key) => storageMap.delete(String(key)),
  key: (index) => Array.from(storageMap.keys())[index] ?? null,
  get length() {
    return storageMap.size;
  }
};
globalThis.HTMLElement = class HTMLElement {};
globalThis.HTMLImageElement = class HTMLImageElement {};
globalThis.document = {
  documentElement: {
    dir: "ltr",
    lang: "en",
    dataset: {},
    style: { setProperty: () => {} },
    classList: { add() {}, remove() {}, contains: () => false, toggle: () => false }
  },
  body: { classList: { add() {}, remove() {}, contains: () => false, toggle: () => false } },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  removeEventListener: () => {}
};
globalThis.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  navigator: { language: "en-US", languages: ["en-US"] }
};

const { createStreamScreenMethods05 } =
  await import("./streamScreenMethods-05-maybe-auto-resume-stream.js");

// Streams that count how often the source order is worked out: sorting reads
// each stream's origin, filtering by source only reads its add-on name.
function countedStreams(names, counter) {
  return names.map((addonName, index) => ({
    addonName,
    name: `${addonName} ${index}`,
    url: `https://streams.test/${index}.mkv`,
    get streamOrigin() {
      counter.reads += 1;
      return { kind: "addon", addonName, addonOrderIndex: addonName === "B" ? 0 : 1 };
    }
  }));
}

function screenWith(streams) {
  return {
    ...createStreamScreenMethods05(),
    streams,
    sourceChips: [
      { name: "B", status: "success" },
      { name: "A", status: "success" }
    ],
    getPartySharedEntry: () => null
  };
}

test("every filter of one render shares a single sort of the sources", () => {
  const once = { reads: 0 };
  screenWith(countedStreams(["A", "B", "A", "B", "A"], once)).getFilteredStreams("A");
  assert.ok(once.reads > 0, "the order is worked out from the streams");

  const counter = { reads: 0 };
  const screen = screenWith(countedStreams(["A", "B", "A", "B", "A"], counter));
  const a = screen.getFilteredStreams("A");
  const all = screen.getFilteredStreams("all");
  const b = screen.getFilteredStreams("B");
  assert.equal(screen.getFilteredStreams("A"), a, "a repeated filter is the same list");
  assert.equal(counter.reads, once.reads, "three filters, one sort");

  assert.deepEqual(
    all.map((stream) => stream.addonName),
    ["B", "B", "A", "A", "A"]
  );
  assert.deepEqual(
    a,
    all.filter((stream) => stream.addonName === "A")
  );
  assert.deepEqual(
    b,
    all.filter((stream) => stream.addonName === "B")
  );

  // New streams (or a render, which drops the cache) sort again.
  screen.streams = [...screen.streams];
  screen.getFilteredStreams("A");
  assert.equal(counter.reads, once.reads * 2);
});

test("a chip move reuses the order while the streams and chip order stay the same", () => {
  const counter = { reads: 0 };
  const screen = screenWith(countedStreams(["A", "B", "A", "B", "A"], counter));
  screen.getFilteredStreams("all");
  screen.getOrderedFilterNames();
  const afterFirst = counter.reads;
  assert.ok(afterFirst > 0);

  // What a chip move asks for: the next filter, the chip row, "all" again.
  screen.getFilteredStreams("B");
  screen.getOrderedFilterNames();
  screen.getFilteredStreams("all");
  assert.equal(counter.reads, afterFirst, "nothing is sorted again");

  // A source answering updates its chip in place: its status, not its order.
  screen.sourceChips[1] = { ...screen.sourceChips[1], status: "loading" };
  screen.getFilteredStreams("A");
  assert.equal(counter.reads, afterFirst, "a status change keeps the order");

  // A new chip or a new order index sorts again.
  screen.sourceChips.push({ name: "C", status: "success" });
  screen.getFilteredStreams("A");
  assert.ok(counter.reads > afterFirst);
  const afterChip = counter.reads;
  screen.sourceChips[0] = { ...screen.sourceChips[0], orderIndex: 5 };
  screen.getFilteredStreams("A");
  assert.ok(counter.reads > afterChip);
});
