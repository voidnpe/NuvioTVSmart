// The Home hero text is a layer of its own on Tizen, so a new focused title
// redraws the text only, not the page tiles under it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the modern Home hero text keeps a layer on Tizen", async () => {
  const css = (
    await readFile(new URL("../css/components-16.css", import.meta.url), "utf8")
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(
    /\.tizen-tv \.home-screen-shell\.home-layout-modern \.home-modern-hero-copy\s*\{([^}]*)\}/
  );
  assert.ok(rule, "a Tizen rule for the hero text");
  assert.match(rule[1], /will-change:\s*opacity/);
});
