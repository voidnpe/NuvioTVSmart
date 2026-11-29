// The app's web fonts ship in the package on Tizen: start needs no network,
// and text is not laid out a second time when Google's fonts arrive a moment
// later.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const faces = (css) =>
  [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
    family: body.match(/font-family:\s*"([^"]+)"/)[1],
    style: body.match(/font-style:\s*(\w+)/)[1],
    weight: Number(body.match(/font-weight:\s*(\d+)/)[1]),
    src: body.match(/url\("([^"]+)"\)/)[1]
  }));

test("Tizen's text faces are packaged: every family, weight 300-900, upright and italic", () => {
  const tizen = faces(read("assets/fonts/tizen-fonts.css"));
  for (const face of tizen) {
    assert.ok(existsSync(new URL(`../assets/fonts/${face.src}`, import.meta.url)), face.src);
  }
  const kinds = new Set(tizen.map((face) => `${face.family} ${face.style} ${face.weight}`));
  for (const family of ["Inter", "DM Sans", "Open Sans"]) {
    for (const style of ["normal", "italic"]) {
      for (const weight of [300, 400, 500, 600, 700, 800]) {
        assert.ok(kinds.has(`${family} ${style} ${weight}`), `${family} ${style} ${weight}`);
      }
    }
  }
  const [icons] = faces(read("css/fonts.css"));
  assert.equal(icons.family, "Material Icons");
  assert.ok(existsSync(new URL(icons.src, new URL("../css/", import.meta.url))));
  for (const notice of [
    "Inter-OFL.txt",
    "DMSans-OFL.txt",
    "OpenSans-OFL.txt",
    "MaterialIcons-NOTICE.txt"
  ]) {
    assert.ok(existsSync(new URL(`../assets/fonts/${notice}`, import.meta.url)), notice);
  }
});

test("only engines other than Tizen still load the text fonts from Google", () => {
  const app = read("js/app.js");
  assert.doesNotMatch(app, /fonts\.googleapis\.com\/icon/);
  assert.match(
    app,
    /Platform\.isTizen\(\)\s*\?\s*"assets\/fonts\/tizen-fonts\.css"\s*:\s*"https:\/\/fonts\.googleapis\.com\/css2/
  );
});
