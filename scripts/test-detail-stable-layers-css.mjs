// Details fades its full-screen backdrop, vignette and trailer layers and
// scrolls its content. On Tizen each of them stays a compositor layer while
// Details is open (will-change), so a fade or a scroll step never creates and
// destroys a layer or repaints the whole screen in software.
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

const layers = [
  ".series-detail-backdrop",
  ".series-detail-vignette",
  ".detail-trailer-layer",
  ".series-detail-content"
];

test("Details keeps its faded and scrolled full-screen elements as layers on Tizen", async () => {
  const all = await rules();
  for (const layer of layers) {
    assert.ok(
      all.some(
        (rule) =>
          rule.selectors.includes(`.tizen-tv ${layer}`) && /will-change:\s*opacity/.test(rule.body)
      ),
      `${layer} is a layer for as long as Details is open on Tizen`
    );
    const reset = all.find(
      (rule) =>
        rule.selectors.some((selector) => selector.endsWith(layer)) &&
        /will-change:\s*(auto|unset|initial)/.test(rule.body)
    );
    assert.equal(reset, undefined, `no rule drops the ${layer} layer again`);
  }
});
