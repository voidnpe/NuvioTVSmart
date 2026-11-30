// Settings scrolls its rail by script on every rail step and slides each new
// section in. On Tizen the rail scrolls on the compositor and the section
// area stays a layer, so a rail step does not repaint the rail for every
// scroll frame nor paint the section into the page when its animation ends.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const cssDir = new URL("../css/", import.meta.url);

async function rules() {
  const files = (await readdir(cssDir)).filter((name) => name.endsWith(".css"));
  const sheets = await Promise.all(files.map((name) => readFile(new URL(name, cssDir), "utf8")));
  return sheets
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("}")
    .map((chunk) => chunk.split("{"))
    .filter((parts) => parts.length === 2)
    .map(([selectors, body]) => ({
      selectors: selectors.split(",").map((selector) => selector.replace(/\s+/g, " ").trim()),
      body
    }));
}

const layers = {
  ".settings-sidebar": /will-change:\s*scroll-position/,
  ".settings-content": /will-change:\s*transform,\s*opacity/
};

test("Settings keeps its rail and section area as layers on Tizen", async () => {
  const all = await rules();
  for (const [layer, hint] of Object.entries(layers)) {
    assert.ok(
      all.some((rule) => rule.selectors.includes(`.tizen-tv ${layer}`) && hint.test(rule.body)),
      `${layer} has its layer hint on Tizen`
    );
    const reset = all.find(
      (rule) =>
        rule.selectors.some((selector) => selector.endsWith(layer)) &&
        /will-change:\s*(auto|unset|initial)/.test(rule.body)
    );
    assert.equal(reset, undefined, `no rule drops the ${layer} hint again`);
  }
});

test("Settings fills its layers with the workspace colour on Tizen", async () => {
  const all = await rules();
  const workspace = all.find(
    (rule) => rule.selectors.includes(".settings-workspace") && /background:/.test(rule.body)
  );
  const colour = /background:\s*([^;]+);/.exec(workspace.body)[1].trim();
  for (const layer of Object.keys(layers)) {
    assert.ok(
      all.some(
        (rule) =>
          rule.selectors.includes(`.tizen-tv ${layer}`) &&
          rule.body.includes(`background-color: ${colour}`)
      ),
      `${layer} is opaque in the workspace colour (${colour}), so its text keeps its antialiasing`
    );
  }
  const otherBackgrounds = all.filter(
    (rule) =>
      rule.selectors.some((selector) => /\.settings-workspace$/.test(selector)) &&
      /background/.test(rule.body)
  );
  assert.equal(otherBackgrounds.length, 1, "one workspace colour for every settings style");
});
