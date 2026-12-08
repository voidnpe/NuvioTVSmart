import { LocalStoreBackup } from "./localStoreBackup.js";

let storageRevision = 0;
const revisions = new Map();
let clearRevision = 0;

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
    localStorage.setItem(key, rawValue);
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
