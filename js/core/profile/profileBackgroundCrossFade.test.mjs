import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// The picker's colour follows the focused profile. It used to repaint a
// full-screen gradient on every frame for 520 ms; on a TV that rasterizes in
// software that was the slowest key press of a session. Now the gradient's
// theme part is painted once, on a shade layer, and the profile colour is a
// plain colour under it: a focus change sets one colour and the compositor
// cross-fades the top colour layer's opacity.

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  key: () => null,
  get length() {
    return 0;
  }
};
const styleReads = [];
globalThis.getComputedStyle = (element) => {
  styleReads.push(element);
  return { opacity: element?.style?.opacity ?? "", getPropertyValue: () => "#111111" };
};
const frames = [];
globalThis.requestAnimationFrame = (callback) => frames.push(callback);
globalThis.cancelAnimationFrame = () => {};
globalThis.document = {
  documentElement: { classList: { contains: () => false } },
  body: { classList: { contains: () => false } }
};

const { createProfileSelectionScreenMethods04 } =
  await import("./profileSelectionScreenMethods-04-get-preferred-editor-avatar-button.js");

function fakeScreen() {
  const layer = () => ({ style: {} });
  const base = layer();
  const top = layer();
  const shade = layer();
  const byRole = { "tint-base": base, "tint-top": top, "tint-shade": shade };
  const screen = {
    style: {},
    querySelector: (selector) =>
      byRole[Object.keys(byRole).find((role) => selector.includes(role))] || null
  };
  return { screen, base, top, shade };
}

function picker() {
  const view = fakeScreen();
  const methods = createProfileSelectionScreenMethods04();
  const self = Object.assign(Object.create(methods), {
    container: {
      querySelector: (selector) => (selector === ".profile-screen" ? view.screen : null)
    },
    _bgThemeColors: { background: { r: 13, g: 13, b: 13 }, elevated: { r: 26, g: 26, b: 26 } }
  });
  return { self, ...view };
}

test("a focus change sets one plain colour, on the hidden layer, and fades by opacity", () => {
  const { self, screen, base, top, shade } = picker();
  self.updateBackground("#e53935");
  const finishFade = () => (self._bgFade.startedAt -= 600);
  finishFade();
  const shadeStyle = shade.style.background;
  assert.equal(
    shadeStyle,
    self.buildBackgroundShadeStyle(),
    "the shade is painted with the screen"
  );

  // The top layer shows red: blue goes on the bottom layer and the top fades out.
  const red = top.style.backgroundColor;
  self.updateBackground("#1e88e5");
  assert.equal(base.style.backgroundColor, "rgba(30, 136, 229, 1)");
  assert.equal(top.style.backgroundColor, red, "the visible layer is not touched");
  assert.equal(top.style.opacity, "0");
  assert.equal(top.style.transition, "", "the stylesheet's 520 ms curve runs it");
  finishFade();

  // Now the bottom layer shows blue: green goes on top and fades in.
  self.updateBackground("#43a047");
  assert.equal(top.style.backgroundColor, "rgba(67, 160, 71, 1)");
  assert.equal(base.style.backgroundColor, "rgba(30, 136, 229, 1)");
  assert.equal(top.style.opacity, "1");
  assert.equal(frames.length, 0, "no per-frame work, and nothing waits for a later frame");
  assert.equal(shade.style.background, shadeStyle, "the shade is never painted again");
  for (const layer of [base, top]) {
    assert.equal(layer.style.background, undefined, "a colour layer holds no gradient to raster");
  }
  assert.equal(screen.style.background, undefined, "the screen itself is never repainted");
});

test("a focus change mid-fade holds the colour on screen and fades the new one in", () => {
  const { self, base, top } = picker();
  self.updateBackground("#000000");
  self._bgFade = null;
  self.updateBackground("#ffffff");
  self._bgFade.startedAt -= 260; // half of the 520 ms, eased
  const onScreen = self.getBackgroundColorAt(performance.now());
  assert.ok(onScreen.r > 100 && onScreen.r < 255, `mid-fade colour ${onScreen.r}`);

  self.updateBackground("#ff0000");
  assert.equal(base.style.backgroundColor, `rgba(${onScreen.r}, ${onScreen.g}, ${onScreen.b}, 1)`);
  assert.equal(top.style.backgroundColor, "rgba(255, 0, 0, 1)");
  assert.equal(top.style.opacity, "1");
  assert.equal(top.style.transition, "");
});

test("the shade over the plain colour equals the gradient of that colour", async () => {
  const { self } = picker();
  const stops = (style) =>
    [...style.matchAll(/rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/g)].map((match) =>
      match.slice(1, 5).map(Number)
    );
  const accent = { r: 229, g: 57, b: 53 };
  const channels = [accent.r, accent.g, accent.b];
  // The gradient: the horizontal stops (profile colour at 26 %, 8 %, none)
  // over the vertical ones (theme colour mixed with the profile colour).
  const [left, middle, , , top, mid, bottom] = stops(self.buildBackgroundStyleFromColor(accent));
  const shade = stops(self.buildBackgroundShadeStyle());
  assert.equal(shade.length, 3);
  [top, mid, bottom].forEach((stop, index) => {
    const [, , , alpha] = shade[index];
    for (let channel = 0; channel < 3; channel += 1) {
      const composed = shade[index][channel] * alpha + channels[channel] * (1 - alpha);
      assert.ok(
        Math.abs(stop[channel] - composed) <= 0.5,
        `vertical stop ${index} channel ${channel}`
      );
    }
  });
  const css = (
    await readFile(new URL("../../../css/components-02.css", import.meta.url), "utf8")
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(/\.profile-screen-tint-shade\s*\{([^}]*)\}/)?.[1] || "";
  const masks = [...rule.matchAll(/(?:-webkit-)?mask-image:\s*linear-gradient\(([^;]*)\);/g)].map(
    ([, gradient]) => gradient.replace(/\s+/g, " ").trim()
  );
  assert.equal(masks.length, 2, "prefixed and unprefixed mask");
  assert.equal(masks[0], masks[1]);
  // What the mask keeps of the shade is what the horizontal gradient lets
  // through; the rest is the profile colour underneath.
  assert.equal(
    masks[0],
    `90deg, rgba(0, 0, 0, ${1 - left[3]}) 0%, rgba(0, 0, 0, ${1 - middle[3]}) 45%, #000 72%, #000 100%`
  );
  assert.ok(!/will-change/.test(rule), "the mask is painted into its layer, not applied per frame");
});

test("on Tizen the avatar ring grows by transform and opacity only", async () => {
  const css = (
    await readFile(new URL("../../../css/components-03.css", import.meta.url), "utf8")
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector]) =>
    /\.tizen-tv[^,{]*\.profile-(avatar|name|badge|primary-dot)/.test(selector)
  );
  assert.ok(rules.length > 0, "Tizen rules for the picker cards");
  for (const [, selector, body] of rules) {
    // The focused card is scaled: a permanent layer inside it would be blurred.
    assert.ok(!/will-change/.test(body), `${selector.trim()} is no permanent layer`);
    const transition = body.match(/transition:([^;]+);/);
    if (!transition) continue;
    const properties = transition[1]
      .replace(/\([^)]*\)/g, "")
      .split(",")
      .map((part) => part.trim().split(/\s+/)[0])
      .filter((property) => property !== "none");
    for (const property of properties) {
      assert.ok(
        ["opacity", "transform", "color", "background"].includes(property),
        `${selector.trim()} animates ${property}`
      );
    }
  }
  const sizes = [
    ...css.matchAll(/\.tizen-tv \.profile-card\.focused \.profile-avatar-ring\s*\{([^}]*)\}/g)
  ];
  assert.ok(
    sizes.some(([, body]) => /width:\s*228px/.test(body)),
    "the focused ring keeps its resting layout"
  );
});
