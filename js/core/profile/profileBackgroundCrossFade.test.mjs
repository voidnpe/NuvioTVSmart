import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// The picker's colour follows the focused profile. It used to repaint a
// full-screen gradient on every frame for 520 ms; on a TV that rasterizes in
// software that was the slowest key press of a session. Now each focus
// change paints one gradient once, on a layer that is hidden, and the
// compositor cross-fades the top layer's opacity.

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
// Runs the frames the colour change waits for (two, one after the other).
function flushFrames() {
  let guard = 0;
  while (frames.length && guard < 10) {
    frames.splice(0).forEach((callback) => callback());
    guard += 1;
  }
}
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
  const screen = {
    style: {},
    querySelector: (selector) =>
      selector.includes("tint-base") ? base : selector.includes("tint-top") ? top : null
  };
  return { screen, base, top };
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

test("a focus change paints the new gradient once, on the hidden layer, and fades by opacity", () => {
  const { self, screen, base, top } = picker();
  self.updateBackground("#e53935");
  const finishFade = () => (self._bgFade.startedAt -= 600);
  finishFade();
  frames.length = 0;

  // The top layer shows red: blue goes on the bottom layer and the top fades out.
  const red = top.style.background;
  self.updateBackground("#1e88e5");
  flushFrames();
  assert.equal(
    base.style.background,
    self.buildBackgroundStyleFromColor({ r: 30, g: 136, b: 229 })
  );
  assert.equal(top.style.background, red, "the visible layer is not repainted");
  assert.equal(top.style.opacity, "0");
  assert.equal(top.style.transition, "", "the stylesheet's 520 ms curve runs it");
  finishFade();

  // Now the bottom layer shows blue: green goes on top and fades in.
  const blue = base.style.background;
  self.updateBackground("#43a047");
  flushFrames();
  assert.equal(top.style.background, self.buildBackgroundStyleFromColor({ r: 67, g: 160, b: 71 }));
  assert.equal(base.style.background, blue);
  assert.equal(top.style.opacity, "1");
  assert.equal(frames.length, 0, "no per-frame work once the colour is set");
  assert.equal(screen.style.background, undefined, "the screen itself is never repainted");
});

test("a focus change mid-fade holds the colour on screen and fades the new one in", () => {
  const { self, base, top } = picker();
  self.updateBackground("#000000");
  self._bgFade = null;
  self.updateBackground("#ffffff");
  flushFrames();
  self._bgFade.startedAt -= 260; // half of the 520 ms, eased
  const onScreen = self.getBackgroundColorAt(performance.now());
  assert.ok(onScreen.r > 100 && onScreen.r < 255, `mid-fade colour ${onScreen.r}`);

  self.updateBackground("#ff0000");
  flushFrames();
  assert.equal(base.style.background, self.buildBackgroundStyleFromColor(onScreen));
  assert.equal(top.style.background, self.buildBackgroundStyleFromColor({ r: 255, g: 0, b: 0 }));
  assert.equal(top.style.opacity, "1");
  assert.equal(top.style.transition, "");
});

test("the gradient is linear in the profile colour, so a cross-fade equals the colour fade", () => {
  const { self } = picker();
  const stops = (color) =>
    [
      ...self
        .buildBackgroundStyleFromColor(color)
        .matchAll(/rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/g)
    ].map((match) => match.slice(1, 5).map(Number));
  const from = { r: 229, g: 57, b: 53 };
  const to = { r: 30, g: 136, b: 229 };
  const eased = 0.37;
  const mixed = {
    r: from.r + (to.r - from.r) * eased,
    g: from.g + (to.g - from.g) * eased,
    b: from.b + (to.b - from.b) * eased
  };
  const [a, b, m] = [stops(from), stops(to), stops(mixed)];
  m.forEach((stop, index) => {
    for (let channel = 0; channel < 4; channel += 1) {
      const blended = a[index][channel] * (1 - eased) + b[index][channel] * eased;
      assert.ok(Math.abs(stop[channel] - blended) <= 1, `stop ${index} channel ${channel}`);
    }
  });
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

test("a focus change sets the colour two frames later, in a commit of its own", () => {
  const { self, base, top } = picker();
  self.updateBackground("#e53935");
  self._bgFade.startedAt -= 600;
  frames.length = 0;
  const before = [base.style.background, top.style.background];
  self.updateBackground("#1e88e5");
  self.updateBackground("#43a047"); // a second key before it: only the latest colour is painted
  assert.deepEqual(
    [base.style.background, top.style.background],
    before,
    "nothing painted in the key's frame"
  );
  frames.splice(0).forEach((callback) => callback());
  assert.deepEqual([base.style.background, top.style.background], before, "nor in the next one");
  frames.splice(0).forEach((callback) => callback());
  const green = self.buildBackgroundStyleFromColor({ r: 67, g: 160, b: 71 });
  assert.ok([base.style.background, top.style.background].includes(green));
  assert.ok(
    ![base.style.background, top.style.background].includes(
      self.buildBackgroundStyleFromColor({ r: 30, g: 136, b: 229 })
    )
  );
  assert.equal(frames.length, 0);
});
