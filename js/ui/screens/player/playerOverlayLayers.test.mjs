import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Showing and hiding the player controls over the video must not create
// layers or run layout animations (harness: 3 layer births and 7 main-thread
// transitions per show before, 1 and 1 after).

const css = async (name) => readFile(new URL(`../../../../css/${name}`, import.meta.url), "utf8");
const rule = (text, selector) => {
  const start = text.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} exists`);
  return text.slice(start, text.indexOf("}", start));
};

test("the controls overlay keeps its own layer", async () => {
  assert.match(
    rule(await css("components-30.css"), ".player-controls-overlay"),
    /will-change:\s*opacity/
  );
});

test("hidden skip-intro and next-episode cards do not animate their position", async () => {
  const text = await css("components-33.css");
  for (const selector of [".player-skip-intro.hidden", ".player-next-episode-card.hidden"]) {
    assert.match(rule(text, selector), /transition:\s*opacity 180ms ease;/);
  }
});
