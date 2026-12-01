#!/usr/bin/env node
// Fork tooling (fork branch only, never part of an upstream PR).
//
//   node .github/fork/sync.mjs resolve
//       After `git merge` stopped: resolves the conflicts a fork expects by
//       rule and stages them, or exits 1 naming the files it cannot resolve.
//       package.json: the other side's file, plus every word this side added
//       to an npm script (test registrations), keeping this side's version.
//       package-lock.json, appinfo.json: the other side's file with this
//       side's version.
//   node .github/fork/sync.mjs resolve --rebase
//       The same while a topic branch is rebased onto upstream (where git's
//       "ours" is upstream and "theirs" the topic's commit): upstream's file
//       plus the test registrations the commit added. A commit that changed
//       anything else in package.json is left for a person.
//   node .github/fork/sync.mjs next-version <forkVersion> <upstreamVersion>
//       The next fork release: upstream x.y.z -> x.y.(100 * (z + 1) + n).
//   node .github/fork/sync.mjs bump <version>
//       Writes the version into package.json, package-lock.json, appinfo.json.
//   node .github/fork/sync.mjs release-notes <pull requests.json> <previous tag>
//       <upstream subjects file> <upstream merged: 1|0> <topics file>
//       Prints the body of the release at HEAD. Its own lines come from the
//       topic branches the fork merged since the previous release (see
//       releaseTopics); the pull requests announced are written to the topics
//       file, which the release tag keeps for the releases after it.
//   node .github/fork/sync.mjs restore-notes <tag>
//       Prints the body of a rollback release.
//   node .github/fork/sync.mjs failure-reason < log of a run's failed steps
//       Prints the line that says why the run failed, for the health issue.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const VERSION_FILES = ["package.json", "package-lock.json", "appinfo.json"];

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
  if (!match) throw new Error(`Not a version: ${version}`);
  return match.slice(1).map(Number);
}

export function nextForkVersion(forkVersion, upstreamVersion) {
  const [major, minor, patch] = parseVersion(upstreamVersion);
  const [forkMajor, forkMinor, forkPatch] = parseVersion(forkVersion);
  const base = 100 * (patch + 1);
  const sameUpstream =
    forkMajor === major && forkMinor === minor && forkPatch >= base && forkPatch < base + 100;
  return `${major}.${minor}.${sameUpstream ? forkPatch + 1 : base}`;
}

// Words `ours` added to a script since `base`, placed into `theirs` after
// the closest earlier word of `ours` that `theirs` still has (a test file
// stays inside its own `node --test` list), or at the start.
export function mergeScript(base = "", ours = "", theirs = "") {
  const before = base.split(" ");
  const mine = ours.split(" ");
  const result = theirs ? theirs.split(" ") : [];
  mine.forEach((word, index) => {
    if (before.includes(word) || result.includes(word)) return;
    let at = 0;
    for (let previous = index - 1; previous >= 0; previous -= 1) {
      if (result.includes(mine[previous])) {
        at = result.indexOf(mine[previous]) + 1;
        break;
      }
    }
    result.splice(at, 0, word);
  });
  return result.join(" ");
}

export function mergePackageJson(base, ours, theirs) {
  const merged = { ...theirs, scripts: { ...theirs.scripts } };
  Object.entries(ours.scripts || {}).forEach(([name, value]) => {
    const original = base.scripts?.[name];
    if (value === original) return;
    merged.scripts[name] = mergeScript(original, value, theirs.scripts?.[name]);
  });
  merged.version = ours.version;
  return merged;
}

// package.json during a rebase: upstream's file with the script words the
// topic commit added. Null when the commit also changed other fields.
export function rebasePackageJson(base, upstream, commit) {
  const withoutScripts = ({ scripts, ...rest }) => JSON.stringify(rest);
  if (withoutScripts(commit) !== withoutScripts(base)) return null;
  return { ...mergePackageJson(base, commit, upstream), version: upstream.version };
}

export function withVersion(file, json, version) {
  const result = structuredClone(json);
  result.version = version;
  if (file === "package-lock.json" && result.packages?.[""]) result.packages[""].version = version;
  return result;
}

// What the release notes do to a line: no Markdown emphasis, a capital
// first letter. Translations are keyed by the English line as printed.
function noteText(line) {
  const text = String(line || "")
    .replace(/[_*`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text && text[0].toUpperCase() + text.slice(1);
}

// A pull request body's "## Release note" section: one plain English line,
// and optional translations as "- it: ..." lines.
export function releaseNote(title, body) {
  const lines = String(body || "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const start = lines.findIndex((line) => /^#{2,3}\s+release note\s*$/i.test(line.trim()));
  if (start < 0) return { line: title, translations: {} };
  let english = "";
  const translations = {};
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) break;
    if (!line || /^<!--.*-->$/.test(line)) continue;
    const translation = /^[-*]\s+([a-z]{2,3}(?:-[a-z0-9]+)?):\s*(.+)$/i.exec(line);
    if (translation) translations[translation[1].toLowerCase()] = noteText(translation[2]);
    else if (!english) english = noteText(line.replace(/^[-*]\s+/, ""));
  }
  return english ? { line: english, translations } : { line: title, translations: {} };
}

// {"it":{"English line":"Riga italiana"}} as the comment the app reads.
export function releaseNoteTranslations(entries) {
  const byLanguage = {};
  entries.forEach(({ line, translations }) => {
    Object.entries(translations).forEach(([language, text]) => {
      byLanguage[language] = { ...byLanguage[language], [line]: text };
    });
  });
  if (!Object.keys(byLanguage).length) return "";
  // "-->" would end the comment early.
  const json = JSON.stringify(byLanguage).replace(/-->/g, "--\\u003e");
  return `<!-- release-note-translations ${json} -->`;
}

// A commit subject or pull request line as the person at the TV reads it in
// the update dialog: nothing for changes they cannot notice (tests, CI,
// chores), no commit type, a capital letter, no Markdown markup.
export function userLine(subject) {
  const text = String(subject || "").trim();
  if (/^(test|ci|chore|docs|build|style|refactor)(\([^)]*\))?!?: /.test(text)) return "";
  return noteText(text.replace(/^[a-z]+(\([^)]*\))?!?: /, ""));
}

// The branch a merge commit on the fork branch names in its subject, as in
// "Merge branch 'perf/x' into fork" or "Merge perf/x (#12) into fork".
// Known limit: a merge whose subject does not start with the branch is not
// recognised, and its release says the fallback line instead of the topic's.
export function mergedBranch(subject) {
  const match = /^Merge (?:remote-tracking )?(?:branch )?'?(?:origin\/)?([^'\s]+)/.exec(subject);
  return match ? match[1] : "";
}

// The pull requests a release announces, from what the fork branch merged
// since the previous release: the pull request of each merged topic branch
// and the ones it is stacked on, down to the first one an earlier release
// announced. Branch names identify a topic because its commits do not: the
// sync rebases every topic onto upstream, so a pull request's head is soon a
// different commit from the one the fork merged. `released` holds the numbers
// earlier releases announced; each pull request is announced once.
export function releaseTopics(mergeSubjects, pullRequests, released) {
  const byBranch = new Map();
  // Listed newest first: a branch used again belongs to its newest request.
  pullRequests.forEach((pr) => {
    if (!byBranch.has(pr.headRefName)) byBranch.set(pr.headRefName, pr);
  });
  const topics = new Map();
  mergeSubjects.forEach((subject) => {
    const stack = new Set();
    let pr = byBranch.get(mergedBranch(subject));
    while (pr && !stack.has(pr.number) && !released.has(pr.number)) {
      stack.add(pr.number);
      topics.set(pr.number, pr);
      pr = byBranch.get(pr.baseRefName);
    }
  });
  return [...topics.values()];
}

export const FALLBACK_NOTE = {
  line: "Fixes and improvements.",
  translations: { it: "Correzioni e miglioramenti." }
};

// The body of a fork release, as GitHub shows it and the app's update dialog
// reads it. It never comes out empty and never says a line twice: a release
// with nothing to name (a topic merged again after a fix, a commit made on the
// fork branch itself) says so with the fallback line.
export function releaseNotesBody({
  forkNotes = [],
  upstreamSubjects = [],
  upstreamMerged = false
}) {
  const printed = new Set();
  const once = (line) => {
    const key = line.toLowerCase();
    if (!line || printed.has(key)) return false;
    printed.add(key);
    return true;
  };
  let notes = forkNotes.map((note) => ({ ...note, line: userLine(note.line) }));
  const fork = notes
    .map((note) => note.line)
    .filter(once)
    .sort();
  const upstream = upstreamSubjects.map(userLine).filter(once);
  if (!upstream.length && upstreamMerged) fork.push("Changes from NuvioTVSmart upstream");
  if (!fork.length && !upstream.length) {
    fork.push(FALLBACK_NOTE.line);
    notes = [FALLBACK_NOTE];
  }
  const bullets = (lines) => lines.map((line) => `- ${line}`);
  const body = [];
  if (fork.length) body.push("## Changes", ...bullets(fork));
  if (fork.length && upstream.length) body.push("");
  if (upstream.length) body.push("## From NuvioTVSmart", ...bullets(upstream));
  // The lines in other languages, hidden on GitHub, read by the app.
  const comment = releaseNoteTranslations(notes);
  if (comment) body.push(comment);
  return `${body.join("\n")}\n`;
}

// The body of a rollback release (fork-rollback.yml).
export function restoreNotes(tag) {
  const note = {
    line: `Restores ${tag}.`,
    translations: { it: `Ripristina la versione ${tag}.` }
  };
  return releaseNotesBody({ forkNotes: [note] });
}

// Why a workflow run failed, from `gh run view --log-failed`: the first line
// that reads like an error, else the last line before the step ended. Only
// the output up to the failed step's exit counts: cleanup steps after it
// print warnings of their own. A guess from the wording; the issue links the
// run for the rest.
export function failureReason(log) {
  const all = String(log || "").split("\n");
  const exit = all.findIndex((line) => /Process completed with exit code/.test(line));
  const lines = (exit >= 0 ? all.slice(0, exit) : all)
    // "job<TAB>step<TAB>timestamp text", with colour codes and markers.
    .map((line) =>
      line
        .replace(/^.*\t/, "")
        .replace(/^\S*\d{4}-\d{2}-\d{2}T[\d:.]+Z ?/, "")
        // Colour codes, raw or as gh prints them without a terminal ("^[[33m").
        .replace(/(?:\u001b|\^\[)\[[\d;]*m/g, "")
        .replace(/^##\[\w+\]/, "")
        .trim()
    )
    .filter(Boolean);
  const telling = lines.find((line) =>
    /\b(error|fatal|rejected|failed|denied|conflict|cannot|not ok)\b|✖|Code style issues/i.test(
      line
    )
  );
  // Inside a Markdown code span in the issue.
  return (telling || lines.at(-1) || "").replace(/`/g, "'").slice(0, 200);
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function stage(file, stageNumber) {
  return JSON.parse(git("show", `:${stageNumber}:${file}`));
}

function writeJson(file, json) {
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}

function resolve({ rebase = false } = {}) {
  const conflicted = git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
  // A rebase that stopped without a conflict stopped for another reason.
  if (rebase && !conflicted.length) {
    console.error("Nothing to resolve: the rebase stopped for another reason");
    process.exit(1);
  }
  const unknown = conflicted.filter((file) => !VERSION_FILES.includes(file));
  if (unknown.length) {
    console.error(`Cannot resolve by rule: ${unknown.join(", ")}`);
    process.exit(1);
  }
  conflicted.forEach((file) => {
    const ours = stage(file, 2);
    const theirs = stage(file, 3);
    let merged;
    if (rebase) {
      merged = file === "package.json" ? rebasePackageJson(stage(file, 1), ours, theirs) : ours;
      if (!merged) {
        console.error(`Cannot resolve by rule: ${file} changes more than test registrations`);
        process.exit(1);
      }
    } else {
      merged =
        file === "package.json"
          ? mergePackageJson(stage(file, 1), ours, theirs)
          : withVersion(file, theirs, ours.version);
    }
    // Not formatted here: dependencies may not be installable before this
    // runs; the workflow formats the files after npm ci.
    writeJson(file, merged);
    git("add", file);
    console.log(`resolved ${file}`);
  });
}

function bump(version) {
  parseVersion(version);
  VERSION_FILES.forEach((file) => {
    writeJson(file, withVersion(file, JSON.parse(readFileSync(file, "utf8")), version));
    execFileSync("npx", ["prettier", "--write", file], { stdio: "ignore" });
  });
}

function releaseNotes(pullRequestsFile, previous, upstreamFile, upstreamMerged, topicsFile) {
  const pullRequests = JSON.parse(readFileSync(pullRequestsFile, "utf8"));
  const merges = (range) =>
    git("log", "--first-parent", "--merges", "--format=%s", range).split("\n").filter(Boolean);
  // Announced before: what the earlier release tags recorded, and every
  // topic branch the fork merged before the previous release (tags older
  // than this record keeping missed topics whose head had moved).
  const released = new Set();
  if (previous) {
    const records = git("tag", "--merged", previous, "--format=%(contents)");
    for (const [, number] of records.matchAll(/^topic (\d+)/gm)) released.add(Number(number));
    const earlier = new Set(merges(previous).map(mergedBranch));
    pullRequests.forEach((pr) => earlier.has(pr.headRefName) && released.add(pr.number));
  }
  const topics = releaseTopics(
    merges(previous ? `${previous}..HEAD` : "HEAD"),
    pullRequests,
    released
  );
  writeFileSync(topicsFile, topics.map((pr) => `topic ${pr.number}\n`).join(""));
  process.stdout.write(
    releaseNotesBody({
      forkNotes: topics.map((pr) => releaseNote(pr.title, pr.body)),
      upstreamSubjects: readFileSync(upstreamFile, "utf8").split("\n"),
      upstreamMerged: upstreamMerged === "1"
    })
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "resolve") resolve({ rebase: args[0] === "--rebase" });
  else if (command === "next-version") console.log(nextForkVersion(args[0], args[1]));
  else if (command === "bump") bump(args[0]);
  else if (command === "release-notes") releaseNotes(...args);
  else if (command === "failure-reason") console.log(failureReason(readFileSync(0, "utf8")));
  else if (command === "restore-notes") process.stdout.write(restoreNotes(args[0]));
  else {
    console.error(
      "usage: sync.mjs resolve [--rebase] | next-version <fork> <upstream> | bump <version> | release-notes <pull requests.json> <previous tag> <upstream subjects file> <1|0> <topics file> | restore-notes <tag> | failure-reason"
    );
    process.exit(2);
  }
}
