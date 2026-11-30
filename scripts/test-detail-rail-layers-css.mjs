// Details rails scroll sideways as compositor layers on Tizen, so a step
// redraws only the cards whose focus changed, not every visible card.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Details rails keep a scroll layer on Tizen", async () => {
  const css = (
    await readFile(new URL("../css/components-39.css", import.meta.url), "utf8")
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(/((?:\.tizen-tv \.[\w-]+,?\s*)+)\{([^}]*)\}/);
  assert.ok(rule, "a Tizen rule for the rails");
  for (const track of [
    "series-episode-track",
    "movie-cast-track",
    "series-cast-track",
    "detail-morelike-track",
    "detail-company-track"
  ]) {
    assert.ok(rule[1].includes(`.tizen-tv .${track}`), track);
  }
  assert.match(rule[2], /will-change:\s*scroll-position/);
});
