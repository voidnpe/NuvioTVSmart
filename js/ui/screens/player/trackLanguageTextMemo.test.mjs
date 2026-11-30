import assert from "node:assert/strict";
import { test } from "node:test";

// Track language detection ran the same text functions on the same few
// strings for every track on every track-list event during a player start.
// They now keep their answers and sort the language-name table once.

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const helpers = await import("./playerScreenHelpers-05-normalize-track-language-code.js");
const { LANGUAGE_NAME_ALIASES } = await import("./playerScreenHelpers-02-language-code-aliases.js");

const corpus = [
  "Italian",
  "ita",
  "English 5.1",
  "Brazilian Portuguese",
  "Español (Latinoamérica)",
  "Forced Italian Subtitles",
  "und",
  "Unknown",
  "  Deutsch  ",
  "pt-BR",
  "zh_Hant",
  "Track 1",
  "Italiano - AC3",
  "",
  "日本語"
];

// The pre-memo algorithm, for the identity check.
function referenceInfer(value) {
  const normalized = helpers.normalizeLanguageNameText(value);
  if (!normalized) return "";
  const padded = ` ${normalized} `;
  const entries = Object.entries(LANGUAGE_NAME_ALIASES).sort((a, b) => b[0].length - a[0].length);
  return entries.find(([name]) => padded.includes(` ${name} `))?.[1] || "";
}

test("kept answers are the computed ones, also when asked twice", () => {
  for (const value of [...corpus, ...corpus]) {
    assert.equal(helpers.inferTrackLanguageCodeFromText(value), referenceInfer(value), value);
  }
  for (const value of [undefined, null, 3]) {
    assert.equal(helpers.inferTrackLanguageCodeFromText(value), "", String(value));
    assert.equal(helpers.normalizeTrackLanguageCode(value), "", String(value));
  }
});

test("the language-name table is not sorted again for every text", (t) => {
  const originalEntries = Object.entries;
  let tableReads = 0;
  Object.entries = function (object) {
    if (object === LANGUAGE_NAME_ALIASES) tableReads += 1;
    return originalEntries(object);
  };
  t.after(() => {
    Object.entries = originalEntries;
  });
  for (let index = 0; index < 50; index += 1) {
    helpers.inferTrackLanguageCodeFromText(`Track ${index} Italian`);
    helpers.inferUniqueTrackLanguageCodeFromText(`Track ${index} Italian`);
  }
  assert.ok(tableReads <= 1, `the table was read ${tableReads} times`);
});
