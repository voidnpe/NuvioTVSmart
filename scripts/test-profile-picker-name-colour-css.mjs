// On Tizen the profile picker's name changes colour at once (D15): a colour
// transition runs on the main thread and repaints the name for every frame.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the Tizen profile picker name has no colour transition", async () => {
  const css = (
    await readFile(new URL("../css/components-03.css", import.meta.url), "utf8")
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const name = css.match(/\.tizen-tv \.profile-name\s*\{([^}]*)\}/);
  assert.ok(name, "a Tizen rule for the name");
  assert.match(name[1], /transition:\s*transform 210ms/);
  assert.doesNotMatch(name[1], /color/);
});
