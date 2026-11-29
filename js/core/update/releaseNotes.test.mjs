import assert from "node:assert/strict";
import test from "node:test";

globalThis.__NUVIO_ENV__ = { GITHUB_OWNER: "voidnpe", GITHUB_REPO: "NuvioTVSmart" };
const { composeReleaseNotes } = await import("./releaseNotes.js");
const { getLatestAppUpdate } = await import("./appUpdateService.js");

const lines = (version) =>
  version.items.map((item) => (item.kind === "heading" ? `## ${item.text}` : item.text));

test("every pending release is listed newest first, each line once", () => {
  const { versions, moreCount } = composeReleaseNotes([
    { tag: "1.5.210", notes: "## Changes\n- Faster stream list\n- Chips follow focus" },
    {
      tag: "1.5.209",
      notes: "## Changes\n- Chips follow focus\n\n## From NuvioTVSmart\n- Fixed subtitles"
    },
    { tag: "1.5.208", notes: "## Changes\n- Faster stream list" }
  ]);
  assert.deepEqual(
    versions.map((version) => [version.tag, lines(version)]),
    [
      ["1.5.210", ["## Changes", "Faster stream list", "Chips follow focus"]],
      // The duplicate line goes, and with it the heading left empty.
      ["1.5.209", ["## From NuvioTVSmart", "Fixed subtitles"]]
    ]
  );
  assert.equal(moreCount, 0);
});

test("the five newest versions are listed, the lines of older ones counted", () => {
  const releases = Array.from({ length: 8 }, (_, index) => ({
    tag: `1.5.${210 - index}`,
    notes: `## Changes\n- Change ${index}a\n- Change ${index}b`
  }));
  const { versions, moreCount } = composeReleaseNotes(releases);
  assert.deepEqual(
    versions.map((version) => version.tag),
    ["1.5.210", "1.5.209", "1.5.208", "1.5.207", "1.5.206"]
  );
  assert.equal(moreCount, 6);
});

test("lines show in the UI language a release brings, else in English", () => {
  const notes = [
    "## Changes",
    "- Chips follow focus",
    "- Faster stream list",
    '<!-- release-note-translations {"it":{"Chips follow focus":"I chip seguono il focus"},"pt":{"Faster stream list":"Lista mais rápida"}} -->'
  ].join("\n");
  const italian = composeReleaseNotes([{ tag: "1.5.210", notes }], { locale: "it" });
  assert.deepEqual(lines(italian.versions[0]), [
    "## Changes",
    "I chip seguono il focus",
    "Faster stream list"
  ]);
  const brazilian = composeReleaseNotes([{ tag: "1.5.210", notes }], { locale: "pt-br" });
  assert.deepEqual(lines(brazilian.versions[0]), [
    "## Changes",
    "Chips follow focus",
    "Lista mais rápida"
  ]);
  // The comment itself never shows, even unreadable.
  const broken = composeReleaseNotes([
    { tag: "1.5.210", notes: "- One\n<!-- release-note-translations {oops -->" }
  ]);
  assert.deepEqual(lines(broken.versions[0]), ["One"]);
});

function fetchReleases(list, { listOk = true } = {}) {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.endsWith("/latest")) {
      return { ok: true, json: async () => list[0] };
    }
    return listOk
      ? { ok: true, json: async () => list }
      : { ok: false, status: 403, json: async () => ({}) };
  };
  return { urls, fetchImpl };
}

const release = (tag, body, extra = {}) => ({
  tag_name: tag,
  name: tag,
  body,
  assets: [],
  ...extra
});

test("the update check reads the pending releases' notes with one more request", async () => {
  const { urls, fetchImpl } = fetchReleases([
    release("1.5.210", "- Ten"),
    release("1.5.211-beta", "- Beta", { prerelease: true }),
    release("1.5.208", "- Eight"),
    release("1.5.209", "- Nine"),
    release("1.5.207", "- Installed")
  ]);
  const update = await getLatestAppUpdate({ currentVersion: "1.5.207", fetchImpl });
  assert.deepEqual(urls, [
    "https://api.github.com/repos/voidnpe/NuvioTVSmart/releases/latest",
    "https://api.github.com/repos/voidnpe/NuvioTVSmart/releases?per_page=30"
  ]);
  assert.deepEqual(update.releases, [
    { tag: "1.5.210", notes: "- Ten" },
    { tag: "1.5.209", notes: "- Nine" },
    { tag: "1.5.208", notes: "- Eight" }
  ]);
});

test("without the list the offered release's own notes stay", async () => {
  const { fetchImpl } = fetchReleases([release("1.5.210", "- Ten")], { listOk: false });
  const update = await getLatestAppUpdate({ currentVersion: "1.5.207", fetchImpl });
  assert.equal(update.notes, "- Ten");
  assert.deepEqual(update.releases, []);
});
