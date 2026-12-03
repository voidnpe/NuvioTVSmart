// What the update dialog lists: the notes of every release between the
// installed version and the offered one, newest first, each line once.
//
// A fork release body is Markdown ("## Changes", "- line") and may end with
// one HTML comment that GitHub does not show, holding the lines in other
// languages: <!-- release-note-translations {"it":{"English line":"Riga"}} -->

const TRANSLATIONS_LINE = /^<!--\s*release-note-translations\s+([\s\S]*?)\s*-->$/;
const MAX_VERSIONS = 5;

function cleanLine(text) {
  return String(text || "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(\*\*|__|\*|_|~~|`)/g, "")
    .trim();
}

// One release body as { items: [{ kind, text, key }], translations }, kind
// "heading", "bullet" or "paragraph". key is the English text, which
// translations are keyed by.
export function parseReleaseNotes(body) {
  const items = [];
  let translations = {};
  String(body || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      const embedded = TRANSLATIONS_LINE.exec(line);
      if (embedded) {
        try {
          const parsed = JSON.parse(embedded[1]);
          if (parsed && typeof parsed === "object") translations = parsed;
        } catch (_) {
          // Unreadable translations: the English lines still show.
        }
        return;
      }
      if (/^<!--[\s\S]*-->$/.test(line)) return;
      let kind = "paragraph";
      let raw = line;
      if (/^#{1,3}\s+/.test(line)) {
        kind = "heading";
        raw = line.replace(/^#{1,3}\s+/, "");
      } else if (/^[-*+]\s+/.test(line)) {
        kind = "bullet";
        raw = line.replace(/^[-*+]\s+/, "");
      }
      const text = cleanLine(raw);
      if (text) items.push({ kind, text, key: raw.trim() });
    });
  return { items, translations };
}

function translate(translations, locale, key) {
  const normalized = String(locale || "").toLowerCase();
  const byLanguage = translations?.[normalized] || translations?.[normalized.split("-")[0]];
  const translated =
    byLanguage && typeof byLanguage[key] === "string" ? cleanLine(byLanguage[key]) : "";
  return translated || null;
}

// releases: [{ tag, notes }], newest first. Returns the newest MAX_VERSIONS
// versions that still have a line after duplicates are merged into the
// newest release that lists them, and how many lines the older ones hold.
export function composeReleaseNotes(releases, { locale = "en", maxVersions = MAX_VERSIONS } = {}) {
  const seen = new Set();
  const versions = [];
  let moreCount = 0;
  (Array.isArray(releases) ? releases : []).forEach((release) => {
    const { items, translations } = parseReleaseNotes(release?.notes);
    const kept = [];
    items.forEach((item) => {
      if (item.kind === "heading") {
        kept.push(item);
        return;
      }
      if (seen.has(item.key)) return;
      seen.add(item.key);
      kept.push({ ...item, text: translate(translations, locale, item.key) || item.text });
    });
    // A heading whose lines were all listed by a newer release goes too.
    const lines = kept.filter(
      (item, index) =>
        item.kind !== "heading" || (kept[index + 1] && kept[index + 1].kind !== "heading")
    );
    const count = lines.filter((item) => item.kind !== "heading").length;
    if (!count) return;
    if (versions.length < maxVersions) {
      versions.push({
        tag: String(release?.tag || ""),
        items: lines.map(({ kind, text }) => ({ kind, text }))
      });
    } else {
      moreCount += count;
    }
  });
  return { versions, moreCount };
}
