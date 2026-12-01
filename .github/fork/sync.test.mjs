import assert from "node:assert/strict";
import test from "node:test";
import {
  failureReason,
  mergePackageJson,
  mergedBranch,
  mergeScript,
  nextForkVersion,
  rebasePackageJson,
  releaseNote,
  releaseNotesBody,
  releaseNoteTranslations,
  releaseTopics,
  restoreNotes,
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

const pullRequest = (number, headRefName, baseRefName = "main", note = `Note ${number}.`) => ({
  number,
  headRefName,
  baseRefName,
  title: `perf(x): title ${number}`,
  body: `## Release note\n${note}\n- it: Nota ${number}.`
});

test("a merge names its topic branch, whatever commit the pull request is at now", () => {
  assert.equal(mergedBranch("Merge branch 'perf/a' into fork"), "perf/a");
  assert.equal(mergedBranch("Merge remote-tracking branch 'origin/fix/b' into fork"), "fix/b");
  assert.equal(mergedBranch("Merge perf/c (#64) into fork"), "perf/c");
  assert.equal(mergedBranch("chore(release): 1.5.300"), "");
  // Names no topic has: upstream merges and free wording announce nothing.
  const prs = [pullRequest(1, "perf/a")];
  [
    "Merge remote-tracking branch 'upstream/main' into fork",
    "Merge branch 'main' into fork",
    "Merge rebased topic branches into fork",
    "Merge pull request #1987 from someone/perf/a"
  ].forEach((subject) => assert.deepEqual(releaseTopics([subject], prs, new Set()), []));
});

test("a release announces the merged topics and their unreleased bases, each once", () => {
  const prs = [
    pullRequest(4, "perf/d", "perf/c"),
    pullRequest(3, "perf/c", "perf/b"),
    pullRequest(2, "perf/b", "perf/a"),
    pullRequest(1, "perf/a")
  ];
  const numbers = (subjects, released) =>
    releaseTopics(subjects, prs, new Set(released)).map((pr) => pr.number);
  // A stacked topic brings the bases no release had yet.
  assert.deepEqual(numbers(["Merge branch 'perf/b' into fork"], []), [2, 1]);
  // A base released earlier is not repeated, nor anything below it.
  assert.deepEqual(numbers(["Merge branch 'perf/d' into fork"], [2]), [4, 3]);
  // Two merges that share a base say it once.
  assert.deepEqual(
    numbers(["Merge branch 'perf/c' into fork", "Merge branch 'perf/d' into fork"], [1]),
    [3, 2, 4]
  );
  // A topic merged again after a fix was announced already.
  assert.deepEqual(numbers(["Merge branch 'perf/a' into fork"], [1]), []);
  // Bases that point at each other end.
  const loop = [pullRequest(6, "perf/f", "perf/e"), pullRequest(5, "perf/e", "perf/f")];
  assert.equal(releaseTopics(["Merge branch 'perf/f' into fork"], loop, new Set()).length, 2);
});

test("release notes are never empty and never say a line twice", () => {
  const note = (line, it) => ({ line, translations: it ? { it } : {} });
  assert.equal(
    releaseNotesBody({
      forkNotes: [note("Home is smoother.", "Home più fluida."), note("ci(fork): pin actions")],
      upstreamSubjects: [
        "fix(player): keep the subtitle `delay`",
        "chore: bump",
        "",
        "Home is smoother."
      ],
      upstreamMerged: true
    }),
    [
      "## Changes",
      "- Home is smoother.",
      "",
      "## From NuvioTVSmart",
      "- Keep the subtitle delay",
      '<!-- release-note-translations {"it":{"Home is smoother.":"Home più fluida."}} -->',
      ""
    ].join("\n")
  );
  // The same note from two pull requests (a topic and the one stacked on it).
  assert.equal(
    releaseNotesBody({ forkNotes: [note("Faster."), note("faster.")] }),
    "## Changes\n- Faster.\n"
  );
  // Upstream merged, with nothing a person would notice.
  assert.equal(
    releaseNotesBody({ upstreamSubjects: ["test: x"], upstreamMerged: true }),
    "## Changes\n- Changes from NuvioTVSmart upstream\n"
  );
  // Nothing to name at all: a topic merged again, a commit on the fork branch.
  const fallback = [
    "## Changes",
    "- Fixes and improvements.",
    '<!-- release-note-translations {"it":{"Fixes and improvements.":"Correzioni e miglioramenti."}} -->',
    ""
  ].join("\n");
  assert.equal(releaseNotesBody({}), fallback);
  assert.equal(releaseNotesBody({ forkNotes: [note("ci(fork): pin actions")] }), fallback);
});

test("the rebuilt pull request and the repeated base, end to end", () => {
  const prs = [pullRequest(2, "perf/b", "perf/a"), pullRequest(1, "perf/a")];
  const body = (subjects, released) =>
    releaseNotesBody({
      forkNotes: releaseTopics(subjects, prs, new Set(released)).map((pr) =>
        releaseNote(pr.title, pr.body)
      )
    });
  // perf/a was merged at a commit its rebuilt pull request no longer has.
  assert.match(body(["Merge branch 'perf/a' into fork"], []), /^## Changes\n- Note 1\.\n<!--/);
  // perf/b, stacked on the released perf/a, says only its own line.
  const stacked = body(["Merge branch 'perf/b' into fork"], [1]);
  assert.match(stacked, /- Note 2\./);
  assert.doesNotMatch(stacked, /Note 1\./);
});

test("a rollback release says which release it restores", () => {
  assert.equal(
    restoreNotes("1.5.327"),
    [
      "## Changes",
      "- Restores 1.5.327.",
      '<!-- release-note-translations {"it":{"Restores 1.5.327.":"Ripristina la versione 1.5.327."}} -->',
      ""
    ].join("\n")
  );
});

test("a failed run is explained by the line of its log that says why", () => {
  const log = (...lines) =>
    lines.map((line) => `sync\tMerge upstream\t2026-11-30T03:17:42.1234567Z ${line}`).join("\n");
  assert.equal(
    failureReason(
      log(
        "Merge made by the 'ort' strategy.",
        "\u001b[33m[warn]\u001b[39m js/app.js",
        "husky - pre-commit script failed (code 1)",
        "##[error]Process completed with exit code 1."
      )
    ),
    "husky - pre-commit script failed (code 1)"
  );
  assert.equal(
    failureReason(
      log(
        "remote: error: GH013: Repository rule violations found for refs/heads/fork.",
        " ! [remote rejected] HEAD -> fork (push declined due to repository rule violations)",
        "error: failed to push some refs",
        "##[error]Process completed with exit code 1."
      )
    ),
    "remote: error: GH013: Repository rule violations found for refs/heads/fork."
  );
  // Nothing reads like an error: the last line, safe inside a code span.
  assert.equal(failureReason(log("checking", "`npm ci` stopped")), "'npm ci' stopped");
  assert.equal(failureReason(""), "");
});

test("failureReason reads the failed step, not the warnings of later cleanup", () => {
  const log = [
    "check (fix/x, abc)\tUNKNOWN STEP\t2026-12-01T08:36:35.1Z Checking formatting...",
    "check (fix/x, abc)\tUNKNOWN STEP\t2026-12-01T08:36:35.2Z [^[[33mwarn^[[39m] a.js",
    "check (fix/x, abc)\tUNKNOWN STEP\t2026-12-01T08:36:35.2Z [^[[33mwarn^[[39m] Code style issues found in the above file.",
    "check (fix/x, abc)\tUNKNOWN STEP\t2026-12-01T08:36:35.3Z ##[error]Process completed with exit code 123.",
    "check (fix/x, abc)\tUNKNOWN STEP\t2026-12-01T08:36:36.0Z ##[warning]Node.js 20 is deprecated. Actions failed to update."
  ].join("\n");
  assert.equal(failureReason(log), "[warn] Code style issues found in the above file.");
});
