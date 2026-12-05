// The Home hero logo is a layer of its own on Tizen, so a new title's logo
// fades in without creating and dropping a layer each time.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the modern Home hero logo keeps a layer on Tizen", async () => {
  const css = (
    await readFile(new URL("../css/components-16.css", import.meta.url), "utf8")
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(
    /\.tizen-tv \.home-screen-shell\.home-layout-modern \.home-hero-logo\s*\{([^}]*)\}/
  );
  assert.ok(rule, "a Tizen rule for the hero logo");
  assert.match(rule[1], /will-change:\s*opacity/);
});
