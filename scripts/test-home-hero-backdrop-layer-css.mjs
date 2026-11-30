// The modern Home hero cross-fades its backdrops by opacity. On Tizen they
// are permanent layers, so a hero change does not repaint the page under the
// hero at both ends of the fade.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the modern Home hero backdrops keep their layers on Tizen", async () => {
  const css = (
    await readFile(new URL("../css/components-16.css", import.meta.url), "utf8")
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(
    /\.tizen-tv \.home-screen-shell\.home-layout-modern \.home-modern-hero-media \.home-hero-backdrop\s*\{([^}]*)\}/
  );
  assert.ok(rule, "a Tizen rule for the hero backdrops");
  assert.match(rule[1], /will-change:\s*opacity/);
  // The ghost and the entering backdrop carry the same class, so the rule
  // covers both ends of the cross-fade.
  const swap = await readFile(
    new URL(
      "../js/ui/screens/home/homeScreenHelpers-03-animate-hero-backdrop-swap.js",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(swap, /className = "home-hero-backdrop home-hero-backdrop-canvas"/);
  assert.match(swap, /backdrop\.cloneNode\(false\)/);
});
