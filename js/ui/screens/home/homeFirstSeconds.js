// Home's first seconds after launch: catalog rows answer one by one for about
// ten seconds, and each answer rendered the whole Home in the next frame
// (about twenty renders and 8-9 s of long tasks in the first 12 s, measured in
// the TV harness). Answers now render in a background task, so the answers that
// arrive meanwhile share one render and a key press runs first. The first
// render mounts the rows near the focus; the others follow a few at a time in
// later tasks.

// Catalog rows mounted below the focused row before the slices start.
export const HOME_FIRST_ROWS_BELOW_FOCUS = 1;
// Catalog rows added per slice.
export const HOME_ROW_SLICE_SIZE = 2;
// A background render still waiting after this long renders in the next frame.
export const HOME_BACKGROUND_RENDER_MAX_WAIT_MS = 1000;

// Runs callback in a scheduler.postTask task of the given priority. Returns
// false when the runtime has no postTask (Chromium before 94), so the caller
// keeps its own timer or frame.
export function postHomeTask(callback, priority, scope = globalThis) {
  if (typeof scope.scheduler?.postTask !== "function") {
    return false;
  }
  scope.scheduler.postTask(callback, { priority }).catch((error) => {
    console.warn("Home task failed", error);
  });
  return true;
}

// navigator.scheduling.isInputPending exists from Chromium 87; older runtimes
// answer false and the work runs as before.
export function isHomeInputPending(scope = globalThis) {
  try {
    return Boolean(scope.navigator?.scheduling?.isInputPending?.());
  } catch (_) {
    return false;
  }
}

// The rows to mount now: all of them without a limit, otherwise the first
// `limit` rows, extended so the focused row and the row below it are mounted.
export function getMountedHomeRows(rows, limit, focusedRowKey = "") {
  if (!Array.isArray(rows) || !Number.isFinite(limit) || rows.length <= limit) {
    return rows;
  }
  const focusedIndex = focusedRowKey
    ? rows.findIndex((row) => String(row?.homeCatalogKey || "") === String(focusedRowKey))
    : -1;
  const count = Math.max(limit, focusedIndex + 1 + HOME_FIRST_ROWS_BELOW_FOCUS);
  return count >= rows.length ? rows : rows.slice(0, count);
}
