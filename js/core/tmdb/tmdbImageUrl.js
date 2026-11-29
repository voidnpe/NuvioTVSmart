import { Platform } from "../../platform/index.js";
import { getTvArtworkPixelRatio } from "../../platform/tvRuntimePerformance.js";

const TMDB_IMAGE_HOST_PATTERN = /^(?:https?:)?\/\/image\.tmdb\.org\//i;
const THETVDB_ARTWORK_PATTERN = /^(https?:\/\/artworks\.thetvdb\.com\/banners\/[^?#]+)\.jpg$/i;

// Match Android TV: Home and library poster cards use w500 sources.
export const TMDB_CARD_POSTER_SIZE = "w500";
// A 1080p panel paints the widest poster card (305 CSS px) at one device pixel
// per CSS pixel, which w342 still covers. Every source is decoded whole before
// it is drawn at card size: by the <img> tag on TVs without OffscreenCanvas,
// and by tvPosterRescaler's worker on the others. On a QN90C the rescaler spent
// 6.5 s of its 4 cores decoding w500 and 600x900 sources during 20 Home key
// presses, about three times the pixels of w342. A 4K panel paints the card at
// two device pixels and keeps w500 so it stays as sharp as Android TV.
export const TMDB_SMALL_CARD_POSTER_SIZE = "w342";

let cachedCardPosterSize = null;

function tvCanUseSmallCardPosters() {
  const isTv = Boolean(Platform.isTizen?.() || Platform.isWebOS?.());
  return isTv && getTvArtworkPixelRatio() === 1;
}

/**
 * TMDB size used for poster-shaped Home/library cards. Computed once per run.
 */
export function preferredTmdbCardPosterSize() {
  if (cachedCardPosterSize === null) {
    cachedCardPosterSize = tvCanUseSmallCardPosters()
      ? TMDB_SMALL_CARD_POSTER_SIZE
      : TMDB_CARD_POSTER_SIZE;
  }
  return cachedCardPosterSize;
}

export function resetPreferredTmdbCardPosterSizeForTests() {
  cachedCardPosterSize = null;
}

/**
 * Keep Home artwork within the source sizes used by Android TV.
 * Keep unrelated artwork URLs byte-for-byte unchanged.
 */
export function normalizeTmdbBackdropUrl(value) {
  const normalized = String(value || "").trim();
  if (!normalized || !TMDB_IMAGE_HOST_PATTERN.test(normalized)) {
    return normalized;
  }
  return normalized.replace(/(\/t\/p\/)(?:original|w780)\//i, "$1w1280/");
}

// Landscape and Continue Watching cards paint their backdrop at most 558x315
// (the widest card setting). At one device pixel per CSS pixel TMDB's w780
// and TheTVDB's 640x360 background thumbnail cover that for a third of
// w1280's pixels. The hero, detail and expanded poster keep w1280.
const THETVDB_BACKGROUND_PATH_PATTERN = /\/(?:fanart|backgrounds)\//i;

export function normalizeTmdbCardBackdropUrl(value) {
  const normalized = normalizeTmdbBackdropUrl(value);
  if (preferredTmdbCardPosterSize() !== TMDB_SMALL_CARD_POSTER_SIZE) {
    return normalized;
  }
  if (TMDB_IMAGE_HOST_PATTERN.test(normalized)) {
    return normalized.replace(/(\/t\/p\/)w1280\//i, "$1w780/");
  }
  return THETVDB_BACKGROUND_PATH_PATTERN.test(normalized)
    ? thetvdbThumbnailUrl(normalized)
    : normalized;
}

// Addon metas (AIOMetadata, ...) hand the hero logo over as the TMDB original,
// which is often a multi-megapixel PNG: the TV decodes all of it to paint a
// 440x200 box. w500 is TMDB's largest logo size and what Android TV's Coil
// target already produces, so the visible result is unchanged.
export function normalizeTmdbLogoUrl(value) {
  const normalized = String(value || "").trim();
  if (!normalized || !TMDB_IMAGE_HOST_PATTERN.test(normalized)) {
    return normalized;
  }
  return normalized.replace(/(\/t\/p\/)original\//i, "$1w500/");
}

// `size` defaults to the card size of this run; a caller painting the poster
// into a wider box passes TMDB_CARD_POSTER_SIZE.
export function normalizeTmdbPosterUrl(value, size = preferredTmdbCardPosterSize()) {
  const normalized = String(value || "").trim();
  if (!normalized || !TMDB_IMAGE_HOST_PATTERN.test(normalized)) {
    return normalized;
  }
  // Addon catalogs send card sizes directly (w500 from the TMDB addon and
  // AIOMetadata, w600_and_h900_bestv2 from others); w342 trades those down too.
  const oversized =
    size === TMDB_SMALL_CARD_POSTER_SIZE
      ? /(\/t\/p\/)(?:original|w500|w780|w600_and_h900_bestv2)\//i
      : /(\/t\/p\/)original\//i;
  return normalized.replace(oversized, `$1${size}/`);
}

// TheTVDB keeps a reduced copy of every banner JPEG next to it as <name>_t.jpg
// (posters 340x500 instead of 680x1000, backgrounds 640x360 instead of up to
// 1920x1080). Any other URL, and a thumbnail already, is returned unchanged.
export function thetvdbThumbnailUrl(value) {
  const url = String(value || "");
  const match = THETVDB_ARTWORK_PATTERN.exec(url);
  return match && !/_t$/i.test(match[1]) ? `${match[1]}_t.jpg` : url;
}
