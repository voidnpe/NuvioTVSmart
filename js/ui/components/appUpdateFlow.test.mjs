import assert from "node:assert/strict";
import test from "node:test";

const storageMap = new Map();
globalThis.localStorage = {
  get length() {
    return storageMap.size;
  },
  key: (index) => [...storageMap.keys()][index] ?? null,
  getItem: (key) => (storageMap.has(String(key)) ? storageMap.get(String(key)) : null),
  setItem: (key, value) => storageMap.set(String(key), String(value)),
  removeItem: (key) => storageMap.delete(String(key))
};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  navigator: { language: "en-US", languages: ["en-US"] }
};

const { formatPackageSize, hiddenFlowView, updateVersionLabel } =
  await import("./appUpdateFlow.js");
const { FLOW_PHASES } = await import("./appUpdateFlowModel.js");
const { buildReleaseNotesContent } = await import("./appUpdatePrompt.js");

const fakeDocument = {
  createElement: () => ({
    children: [],
    appendChild(child) {
      this.children.push(child);
    },
    setAttribute() {}
  })
};
const noteRows = (update) =>
  buildReleaseNotesContent(update, fakeDocument).children.map((row) => [
    row.className.replace("app-update-notes-", ""),
    row.textContent
  ]);

test("the version label carries the Tizen package size like Android", () => {
  assert.equal(formatPackageSize(8915503), "8.9 MB");
  assert.equal(formatPackageSize(512), "1 kB");
  assert.equal(formatPackageSize(null), "");
  assert.equal(
    updateVersionLabel({
      tag: "1.6.0",
      assets: [
        { name: "NuvioTV-webOS-1.6.0.ipk", size: 1 },
        { name: "NuvioTV-Tizen-1.6.0.wgt", size: 8915503 }
      ]
    }),
    "v1.6.0 • 8.9 MB"
  );
  assert.equal(updateVersionLabel({ tag: "v1.6.0", assets: [] }), "v1.6.0");
});

test("the hidden update waits outside the player before it asks for anything", () => {
  assert.deepEqual(hiddenFlowView(FLOW_PHASES.WORKING, true), {
    stripVisible: false,
    reveal: false
  });
  assert.deepEqual(hiddenFlowView(FLOW_PHASES.STAGED, true), {
    stripVisible: false,
    reveal: false
  });
  assert.deepEqual(hiddenFlowView(FLOW_PHASES.ERROR, false), { stripVisible: true, reveal: true });
  assert.deepEqual(hiddenFlowView(FLOW_PHASES.WORKING, false), {
    stripVisible: true,
    reveal: false
  });
});

test("the notes of several pending releases sit under their versions", () => {
  const releases = Array.from({ length: 6 }, (_, index) => ({
    tag: `1.5.${210 - index}`,
    notes: `## Changes\n- Change ${index}`
  }));
  const rows = noteRows({ tag: "1.5.210", notes: releases[0].notes, releases });
  assert.deepEqual(rows.slice(0, 3), [
    ["version", "v1.5.210"],
    ["heading", "Changes"],
    ["bullet", "Change 0"]
  ]);
  assert.equal(rows.filter(([kind]) => kind === "version").length, 5);
  assert.equal(rows.at(-1)[0], "more");
});

test("one pending release keeps today's notes, without a version heading", () => {
  assert.deepEqual(noteRows({ tag: "1.5.210", notes: "## Changes\n- Change", releases: [] }), [
    ["heading", "Changes"],
    ["bullet", "Change"]
  ]);
});
