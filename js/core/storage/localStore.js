import { LocalStoreBackup } from "./localStoreBackup.js";

let storageRevision = 0;
const revisions = new Map();
let clearRevision = 0;

// A TV gives the whole app a few MB of Web Storage and user data (collections,
// settings, progress) shares it with payloads that can be fetched or rebuilt.
// When the area is full, a cache has to go before a write is allowed to fail.
const REBUILDABLE_KEYS = [
  "pluginCodeCache",
  "addonManifestCacheV2",
  "streamLinkCache",
  "homeContinueWatchingEnrichmentCache",
  "homeContinueWatchingDisplaySnapshot",
  "homeLibraryPremieres",
  "libraryBadgeIndex",
  "calendarSnapshots",
  "homeContinueWatchingNoNextUpSeeds",
  "homeContinueWatchingOlderSeedChecks",
  "homeImageCache.v1",
  "nuvio.stream.addonLogoCache.v1",
  "nuvio_tmdb_negative_v1"
];

function storedLengthOf(key) {
  try {
    const value = localStorage.getItem(key);
    return typeof value === "string" ? value.length : 0;
  } catch (_error) {
    return 0;
  }
}

// Drop the largest rebuildable payloads until the freed space covers the value
// that failed to save. Returns false when nothing could be freed.
function reclaimStorageFor(neededLength, skipKey = null) {
  const candidates = REBUILDABLE_KEYS.filter((key) => key !== skipKey)
    .map((key) => ({ key, length: storedLengthOf(key) }))
    .filter((entry) => entry.length > 0)
    .sort((left, right) => right.length - left.length);
  let freed = 0;
  for (let index = 0; index < candidates.length && freed < neededLength; index += 1) {
    const { key, length } = candidates[index];
    try {
      LocalStore.remove(key);
      freed += length;
    } catch (_error) {
      return freed > 0;
    }
  }
  return freed > 0;
}

function bumpRevision(key) {
  revisions.set(key, ++storageRevision);
}

LocalStoreBackup.setOnKeyRestored(bumpRevision);

export const LocalStore = {
  revision(key) {
    return revisions.get(key) || clearRevision;
  },
  get(key, defaultValue = null) {
    try {
      const value = localStorage.getItem(key);
      return value !== null ? JSON.parse(value) : defaultValue;
    } catch (e) {
      console.error("LocalStore get error:", e);
      return defaultValue;
    }
  },

  // True when the value is stored (written now or already identical), false
  // when the write failed (quota, storage unavailable).
  set(key, value) {
    try {
      const rawValue = JSON.stringify(value);
      // Rewriting the stored string changes nothing for a reader, but costs a
      // disk commit that Chromium throttles by bytes per hour (a later, real
      // write can then be lost on a kill), drops every memoized read of the
      // key and queues a backup write. The backup is seeded from localStorage
      // after first Home paint, so it cannot miss a key skipped here.
      if (typeof rawValue === "string" && localStorage.getItem(key) === rawValue) {
        return true;
      }
      this.setRaw(key, rawValue);
      return true;
    } catch (e) {
      console.error("LocalStore set error:", e);
      return false;
    }
  },

  // Write an already-serialized value so hot paths can keep their raw-string
  // memo without parsing the same localStorage value back.
  setRaw(key, rawValue) {
    try {
      localStorage.setItem(key, rawValue);
    } catch (error) {
      if (!reclaimStorageFor(typeof rawValue === "string" ? rawValue.length : 0, key)) {
        throw error;
      }
      localStorage.setItem(key, rawValue);
    }
    revisions.set(key, ++storageRevision);
    if (typeof rawValue === "string") {
      LocalStoreBackup.scheduleSet(key, rawValue);
    }
  },

  remove(key) {
    localStorage.removeItem(key);
    revisions.set(key, ++storageRevision);
    LocalStoreBackup.remove(key);
  },

  clear() {
    localStorage.clear();
    revisions.clear();
    clearRevision = ++storageRevision;
    LocalStoreBackup.clear();
  }
};
