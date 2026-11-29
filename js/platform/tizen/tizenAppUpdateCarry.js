// Keeps the app's localStorage across the one-time reinstall a self-update
// needs when Nuvio was installed with another signing certificate.
// IndexedDB only holds caches (plugin code, catalog snapshots) that Nuvio
// rebuilds, so it is not carried.

export function snapshotLocalStorage(storage = globalThis.localStorage) {
  const entries = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null) entries.push([key, storage.getItem(key)]);
  }
  return JSON.stringify({ version: 1, entries });
}

// Sets every saved key the reinstalled app has not written itself yet, so a
// value written after the reinstall is never overwritten. A key the storage
// refuses (its quota) is skipped; the count is of keys actually set.
export function restoreLocalStorage(snapshot, storage = globalThis.localStorage) {
  let parsed;
  try {
    parsed = JSON.parse(snapshot);
  } catch (_) {
    return 0;
  }
  if (parsed?.version !== 1 || !Array.isArray(parsed.entries)) return 0;
  let restored = 0;
  parsed.entries.forEach((entry) => {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || typeof entry[1] !== "string") {
      return;
    }
    if (storage.getItem(entry[0]) !== null) return;
    try {
      storage.setItem(entry[0], entry[1]);
      restored += 1;
    } catch (_) {
      // Out of quota: the other keys still come back.
    }
  });
  return restored;
}
