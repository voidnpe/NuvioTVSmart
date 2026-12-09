import assert from "node:assert/strict";
import test from "node:test";
import { load } from "cheerio";

const { Router } = await import("../../navigation/routerState.js");
Router.getCurrent ??= () => "home";
const { createPosterCardMarkup, ensureExpandedPosterParts } =
  await import("./homeScreenHelpers-15-create-poster-card-markup.js");

const PARTS = [
  "home-poster-expanded-backdrop",
  "home-poster-trailer-layer",
  "home-poster-expanded-gradient",
  "home-poster-expanded-brand"
];

function card(item, { landscape = false, watched = false } = {}) {
  return createPosterCardMarkup(
    { id: "tt1", type: "movie", name: "Film & Co", ...item },
    0,
    0,
    "movie",
    { homeCatalogKey: "row" },
    true,
    "modern",
    false,
    landscape,
    false,
    watched ? new Set(["tt1"]) : null,
    { customPosterUrlPattern: "", customPosterEnabledScreens: [] }
  );
}

// Just enough of the DOM for ensureExpandedPosterParts, over cheerio. One
// wrapper per node, like the DOM's one element object per node.
const wrappers = new WeakMap();
function element($, node) {
  if (!wrappers.has(node)) wrappers.set(node, wrap($, node));
  return wrappers.get(node);
}
function wrap($, node) {
  const $node = $(node);
  return {
    get dataset() {
      return Object.fromEntries(
        Object.entries(node.attribs)
          .filter(([name]) => name.startsWith("data-"))
          .map(([name, value]) => [
            name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()),
            value
          ])
      );
    },
    classList: { contains: (name) => $node.hasClass(name) },
    querySelector: (selector) => {
      const found = $node.find(selector).get(0);
      return found ? element($, found) : null;
    },
    remove: () => $node.remove(),
    insertAdjacentHTML: (position, html) => {
      if (position === "afterend") $node.after(html);
      else if (position === "beforeend") $node.append(html);
      else throw new Error(position);
    }
  };
}

function frameOf($) {
  return $(".home-poster-frame")
    .children()
    .map(
      (_, child) =>
        `<${child.tagName} ${Object.entries(child.attribs)
          .map(([k, v]) => `${k}="${v}"`)
          .join(" ")}>${$(child)
          .children()
          .map(
            (__, inner) =>
              `<${inner.tagName} ${Object.entries(inner.attribs)
                .map(([k, v]) => `${k}="${v}"`)
                .join(" ")}>${$(inner).text()}`
          )
          .get()
          .join("")}`
    )
    .get();
}

test("a portrait poster card is drawn without its expanded-state parts", () => {
  const markup = card({
    poster: "https://art.example/p.jpg",
    background: "https://art.example/b.jpg",
    logo: "https://art.example/l.png"
  });
  for (const part of PARTS) assert.ok(!markup.includes(part), part);
  const $ = load(markup);
  const article = $("article");
  assert.equal(article.attr("data-backdrop-src"), "https://art.example/b.jpg");
  assert.equal(article.attr("data-logo-src"), "https://art.example/l.png");
  assert.equal(article.attr("data-item-title"), "Film & Co");
});

test("a landscape card keeps its parts: its gradient shows unexpanded", () => {
  const markup = card({ poster: "p.jpg", background: "b.jpg" }, { landscape: true });
  for (const part of PARTS) assert.ok(markup.includes(part), part);
});

test("the parts are built in the old markup's place and form, once", () => {
  const variants = [
    [{ poster: "p.jpg", background: "b.jpg", logo: "l.png" }, { watched: true }],
    [{ poster: "p.jpg" }, {}],
    [{}, {}]
  ];
  for (const [item, options] of variants) {
    const $ = load(card(item, options));
    const node = element($, $("article").get(0));
    assert.equal(ensureExpandedPosterParts(node), true);
    const built = frameOf($);
    assert.equal(ensureExpandedPosterParts(node), false, "idempotent");
    assert.deepEqual(frameOf($), built);
    // The same card drawn as before: every part straight from the markup.
    const $landscape = load(card(item, { ...options, landscape: true }));
    const expected = frameOf($landscape).filter(
      (child) => !child.includes("home-poster-landscape-copy")
    );
    const shape = (list) =>
      list.map((child) => child.replace(/<img class="content-poster"[^>]*>/, "<poster>"));
    assert.deepEqual(shape(built), shape(expected));
  }
});

test("loading and collection cards get no parts", () => {
  const $ = load(
    createPosterCardMarkup(
      { id: "x", isLoading: true },
      0,
      0,
      "movie",
      { homeCatalogKey: "row" },
      true,
      "modern"
    )
  );
  assert.equal(ensureExpandedPosterParts(element($, $("article").get(0))), false);
});

test("built parts follow the card's backdrop, logo and title after an in-place update", () => {
  const $ = load(card({ poster: "p.jpg", background: "b1.jpg", logo: "l1.png", name: "Old name" }));
  const article = $("article");
  const node = element($, article.get(0));
  assert.equal(ensureExpandedPosterParts(node), true);
  const trailer = $(".home-poster-trailer-layer").get(0);
  assert.equal(ensureExpandedPosterParts(node), false, "nothing changed");

  // What homeDomUpdate does to the card for a richer item of the same identity.
  article.attr("data-backdrop-src", "b2.jpg");
  article.attr("data-logo-src", "l2.png");
  article.attr("data-item-title", "New name");
  assert.equal(ensureExpandedPosterParts(node), true);
  assert.equal($(".home-poster-expanded-backdrop").attr("data-src"), "b2.jpg");
  assert.equal($(".home-poster-expanded-logo").attr("data-src"), "l2.png");
  assert.equal($(".home-poster-expanded-logo").attr("alt"), "New name");
  assert.equal($(".home-poster-trailer-layer").get(0), trailer, "a playing trailer stays");
  assert.equal($(".home-poster-expanded-backdrop").length, 1);
  assert.equal($(".home-poster-expanded-brand").length, 1);

  article.attr("data-logo-src", "");
  assert.equal(ensureExpandedPosterParts(node), true);
  assert.equal($(".home-poster-expanded-title").text(), "New name");
  assert.equal($(".home-poster-expanded-logo").length, 0);
  // Same order as the markup: poster, backdrop, trailer, gradient, (badge), brand.
  assert.deepEqual(
    $(".home-poster-frame")
      .children()
      .map((_, child) => $(child).attr("class").split(" ")[0])
      .get(),
    [
      "content-poster",
      "home-poster-expanded-backdrop",
      "home-poster-trailer-layer",
      "home-poster-expanded-gradient",
      "home-poster-expanded-brand"
    ]
  );
});

test("an unnamed item's logo gets the same alt text as the markup gave it", () => {
  const item = { name: "", title: "", poster: "p.jpg", logo: "l.png", id: "" };
  const $ = load(card(item));
  assert.equal(ensureExpandedPosterParts(element($, $("article").get(0))), true);
  const $markup = load(card(item, { landscape: true }));
  assert.equal(
    $(".home-poster-expanded-logo").attr("alt"),
    $markup(".home-poster-expanded-logo").attr("alt")
  );
});

test("parts that came with the markup are left to the markup", () => {
  const $ = load(card({ poster: "p.jpg", background: "b.jpg" }, { landscape: true }));
  const article = $("article");
  article.attr("data-backdrop-src", "other.jpg");
  assert.equal(ensureExpandedPosterParts(element($, article.get(0))), false);
});
