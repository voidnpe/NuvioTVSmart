import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source05 = (
  await readFile(new URL("./homeScreenMethods-05-apply-hero-to-dom.js", import.meta.url), "utf8")
)
  .replace(/^import [\s\S]*?;$/gm, "")
  .replace(/^export /gm, "");

function homeScreen() {
  const normalized = [];
  const context = vm.createContext({
    internals: {
      normalizeHomeRowItem: (row, item) => (normalized.push(item), { ...item, type: row.type }),
      normalizeContinueWatchingItem: (item) => (item ? (normalized.push(item), { ...item }) : null)
    },
    setTimeout,
    clearTimeout
  });
  vm.runInContext(`${source05}\nglobalThis.methods = createHomeScreenMethods05();`, context);
  return { screen: Object.create(context.methods), normalized };
}

function card(dataset) {
  return { dataset, classList: { contains: () => false } };
}

test("one card's hero source is built once until its row item changes", () => {
  const { screen, normalized } = homeScreen();
  const item = { id: "tt1", name: "Film" };
  screen.rows = [{ type: "movie", result: { data: { items: [item] } } }];
  const node = card({ rowIndex: "0", itemIndex: "0" });

  const first = screen.getNodeHeroSource(node);
  for (let index = 0; index < 4; index++) {
    assert.equal(screen.getNodeHeroSource(node), first);
  }
  assert.equal(normalized.length, 1);
  assert.equal(first.type, "movie");

  const refreshed = { id: "tt1", name: "Film (refreshed)" };
  screen.rows = [{ type: "movie", result: { data: { items: [refreshed] } } }];
  assert.equal(screen.getNodeHeroSource(node).name, "Film (refreshed)");
  assert.equal(normalized.length, 2);

  const other = card({ rowIndex: "0", itemIndex: "0" });
  screen.getNodeHeroSource(other);
  assert.equal(normalized.length, 3, "another card builds its own source");
});

test("a Continue Watching card's hero source is built on every call", () => {
  // Its next-up release state and labels depend on the clock and the language.
  const { screen, normalized } = homeScreen();
  screen.continueWatchingRenderedItems = [{ contentId: "tt2" }];
  const node = card({ cwIndex: "0" });
  screen.getNodeHeroSource(node);
  screen.getNodeHeroSource(node);
  assert.equal(normalized.length, 2);
  assert.equal(screen.getNodeHeroSource(card({ cwIndex: "5" })), null);
});

test("a hero's identity is worked out once per item object", async () => {
  const { buildHeroIdentity } =
    await import("./homeScreenHelpers-10-get-cached-continue-watching-enrichment.js");
  let reads = 0;
  const item = {
    get id() {
      reads++;
      return "tt1";
    },
    type: "series"
  };
  const identity = buildHeroIdentity(item);
  const readsForOne = reads;
  assert.ok(readsForOne > 0);
  assert.equal(buildHeroIdentity(item), identity);
  assert.equal(buildHeroIdentity(item), identity);
  assert.equal(reads, readsForOne, "the same object is not normalized again");
  assert.equal(buildHeroIdentity({ id: "tt1", type: "series" }), identity);
  assert.equal(buildHeroIdentity(null), "");
});
