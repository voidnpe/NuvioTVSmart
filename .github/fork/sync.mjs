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
//   node .github/fork/sync.mjs release-note <title> <translations file> < body
//       A pull request's line in the release notes: the English line of its
//       body's "## Release note" section, else its title. The section's
//       "- it: ..." lines go to the translations file, one JSON per line.
//   node .github/fork/sync.mjs release-note-translations <translations file>
//       The HTML comment the app reads those translations from.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "resolve") resolve({ rebase: args[0] === "--rebase" });
  else if (command === "next-version") console.log(nextForkVersion(args[0], args[1]));
  else if (command === "bump") bump(args[0]);
  else if (command === "release-note") {
    const note = releaseNote(args[0], readFileSync(0, "utf8"));
    if (Object.keys(note.translations).length) {
      appendFileSync(args[1], `${JSON.stringify(note)}\n`);
    }
    console.log(note.line);
  } else if (command === "release-note-translations") {
    const entries = existsSync(args[0])
      ? readFileSync(args[0], "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
    const comment = releaseNoteTranslations(entries);
    if (comment) console.log(comment);
  } else {
    console.error(
      "usage: sync.mjs resolve [--rebase] | next-version <fork> <upstream> | bump <version> | release-note <title> <file> | release-note-translations <file>"
    );
    process.exit(2);
  }
}
