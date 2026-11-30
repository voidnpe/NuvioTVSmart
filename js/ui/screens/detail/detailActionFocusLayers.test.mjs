import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// The Details action buttons show focus with a pre-rastered pseudo-element
// faded by opacity, not with border, shadow and colour transitions that run
// on the main thread at every focus move (harness: 5 per key before, 0 after).

const css = await readFile(new URL("../../../../css/components-54.css", import.meta.url), "utf8");
const scope = ":root:not(.performance-constrained) .series-detail-actions";
const block = (selector) => {
  const start = css.indexOf(`${scope} ${selector}`);
  assert.ok(start >= 0, `${selector} is styled`);
  return css.slice(start, css.indexOf("}", start));
};

test("the buttons animate only transform and opacity", () => {
  const transition = block(".series-primary-btn,").match(/transition:([^;]*);/)[1];
  assert.doesNotMatch(transition, /box-shadow|border-color|background-color|color /);
  assert.match(transition, /transform/);
});

test("the focused ring and fill live in a pseudo-element that only fades", () => {
  const before = block(".series-primary-btn::before,");
  assert.match(before, /box-shadow: inset 0 0 0 4px var\(--detail-focus-ring\)/);
  assert.match(before, /opacity: 0/);
  assert.match(before, /will-change: opacity/);
  assert.match(block(".series-primary-btn.focused::before,"), /opacity: 1/);
  assert.match(css, /\.series-circle-btn::before \{\s*background: var\(--secondary-color\);/);
});
