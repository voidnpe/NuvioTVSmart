import assert from "node:assert/strict";
import test from "node:test";
import {
  mergePackageJson,
  mergeScript,
  nextForkVersion,
  rebasePackageJson,
  releaseNote,
  releaseNoteTranslations,
  withVersion
} from "./sync.mjs";

test("fork versions count up from upstream's patch times 100", () => {
  assert.equal(nextForkVersion("1.5.103", "1.5.0"), "1.5.104");
  assert.equal(nextForkVersion("1.5.103", "1.5.1"), "1.5.200");
  assert.equal(nextForkVersion("1.5.0", "1.5.0"), "1.5.100");
  assert.equal(nextForkVersion("1.5.299", "1.6.0"), "1.6.100");
});

test("test files this side registered survive the other side's list", () => {
  assert.equal(
    mergeScript(
      "node --test a.mjs b.mjs",
      "node --test a.mjs mine.mjs b.mjs",
      "node --test a.mjs b.mjs c.mjs"
    ),
    "node --test a.mjs mine.mjs b.mjs c.mjs"
  );
  assert.equal(mergeScript(undefined, "node new.mjs", undefined), "node new.mjs");
  // The word before it is gone on the other side: the next earlier one counts.
  assert.equal(
    mergeScript(
      "node --test a.mjs && npm run perf",
      "node --test a.mjs gone.mjs mine.mjs && npm run perf",
      "node --test a.mjs up.mjs && npm run perf"
    ),
    "node --test a.mjs gone.mjs mine.mjs up.mjs && npm run perf"
  );
});

test("package.json keeps this side's version and its script additions", () => {
  const merged = mergePackageJson(
    { version: "1.5.0", scripts: { test: "node --test a.mjs" }, dependencies: { x: "1" } },
    {
      version: "1.5.103",
      scripts: { test: "node --test a.mjs fork.mjs" },
      dependencies: { x: "1" }
    },
    { version: "1.5.1", scripts: { test: "node --test a.mjs up.mjs" }, dependencies: { x: "2" } }
  );
  assert.equal(merged.version, "1.5.103");
  assert.equal(merged.scripts.test, "node --test a.mjs fork.mjs up.mjs");
  assert.deepEqual(merged.dependencies, { x: "2" });
});

test("the lock file and appinfo take the version in every place", () => {
  const lock = withVersion(
    "package-lock.json",
    { version: "1", packages: { "": { version: "1" } } },
    "2"
  );
  assert.deepEqual(lock, { version: "2", packages: { "": { version: "2" } } });
  assert.deepEqual(withVersion("appinfo.json", { version: "1", id: "x" }, "2"), {
    version: "2",
    id: "x"
  });
});

test("a rebased topic commit keeps upstream's package.json and adds its test files", () => {
  const base = { version: "1.5.0", scripts: { test: "node --test a.mjs b.mjs" }, x: 1 };
  const upstream = { version: "1.5.1", scripts: { test: "node --test a.mjs up.mjs b.mjs" }, x: 2 };
  const commit = { version: "1.5.0", scripts: { test: "node --test a.mjs b.mjs topic.mjs" }, x: 1 };
  assert.deepEqual(rebasePackageJson(base, upstream, commit), {
    version: "1.5.1",
    scripts: { test: "node --test a.mjs up.mjs b.mjs topic.mjs" },
    x: 2
  });
  // A commit that also changed a dependency needs a person.
  assert.equal(rebasePackageJson(base, upstream, { ...commit, x: 3 }), null);
});

test("a pull request's release note is its plain line, else its title", () => {
  const body = [
    "## Summary",
    "Keys chips by source.",
    "",
    "## Release note",
    "<!-- One line for the person at the TV. -->",
    "source chips follow the focus while results `load`",
    "- it: i chip delle fonti seguono il focus",
    "- pt-BR: os chips seguem o foco",
    "",
    "## Testing",
    "- en: not a translation of the note"
  ].join("\r\n");
  assert.deepEqual(releaseNote("fix(stream): key chips", body), {
    line: "Source chips follow the focus while results load",
    translations: { it: "I chip delle fonti seguono il focus", "pt-br": "Os chips seguem o foco" }
  });
  assert.deepEqual(releaseNote("fix(stream): key chips", "## Summary\nNo note."), {
    line: "fix(stream): key chips",
    translations: {}
  });
  assert.deepEqual(releaseNote("fix(stream): key chips", "## Release note\n\n## Testing"), {
    line: "fix(stream): key chips",
    translations: {}
  });
});

test("the translations travel in one comment the app reads", () => {
  assert.equal(releaseNoteTranslations([{ line: "A", translations: {} }]), "");
  const comment = releaseNoteTranslations([
    { line: "Faster list", translations: { it: "Lista più veloce" } },
    { line: "Chips --> focus", translations: { it: "Chip --> focus", de: "Chips folgen" } }
  ]);
  assert.ok(!comment.slice(4, -3).includes("-->"));
  const json = /^<!-- release-note-translations (.*) -->$/.exec(comment)[1];
  assert.deepEqual(JSON.parse(json), {
    it: { "Faster list": "Lista più veloce", "Chips --> focus": "Chip --> focus" },
    de: { "Chips --> focus": "Chips folgen" }
  });
});
