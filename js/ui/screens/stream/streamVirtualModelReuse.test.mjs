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

const { createStreamScreenMethods01 } =
  await import("./streamScreenMethods-01-cancel-scheduled-render.js");

const list = (prefix, count) =>
  Array.from({ length: count }, (_, index) => ({
    name: `${prefix}${index}`,
    url: `https://streams.test/${prefix}${index}.mkv`
  }));

test("a chip move back to a source reuses its virtual keys and model", () => {
  const screen = {
    ...createStreamScreenMethods01(),
    container: { querySelector: () => null },
    streamVirtualHeights: new Map()
  };
  const all = list("a", 30);
  const one = all.slice(0, 10);
  const firstModel = screen.getStreamVirtualModel(all);
  const firstKeys = screen.streamVirtualKeys;
  screen.getStreamVirtualModel(one);
  assert.equal(screen.getStreamVirtualModel(all), firstModel, "the same model object");
  assert.equal(screen.streamVirtualKeys, firstKeys, "the same keys");

  // A measured row height makes the model stale.
  screen.streamVirtualHeights.set(firstKeys[0], 400);
  screen.streamVirtualHeightsVersion = 1;
  screen.getStreamVirtualModel(one);
  const remeasured = screen.getStreamVirtualModel(all);
  assert.notEqual(remeasured, firstModel);
  assert.equal(remeasured.offsets[1], 440, "the measured height and the row gap");
});
