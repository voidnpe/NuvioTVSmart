import { LocalStore } from "../../core/storage/localStore.js";
import { TizenAppUpdate } from "./tizenAppUpdate.js";
import { restoreLocalStorage } from "./tizenAppUpdateCarry.js";

// What happened while Nuvio was closed for a self-update. Asking the Plugin
// Service costs a service start, so it is only asked after Nuvio handed an
// update to the Nuvio Updater, or when this install has never started before,
// which is also how Nuvio starts after the one-time reinstall wiped its data.

export const UPDATE_PENDING_TAG_KEY = "app_update_pending_tag";
export const UPDATE_INSTALL_SEEN_KEY = "app_update_install_seen";

export function markUpdateHandedOff(tag, store = LocalStore) {
  store.set(UPDATE_PENDING_TAG_KEY, String(tag || ""));
}

// A handoff that failed before the Updater took over: the next start has no
// outcome to wait for.
export function clearUpdateHandedOff(store = LocalStore) {
  store.remove(UPDATE_PENDING_TAG_KEY);
}

// How long the first start of an install waits for the Plugin Service to
// start and answer when no update was handed off and the app already has
// data: the first start after an ordinary update to a version with this
// feature. A storage with no data at all is either a first install or the
// first start after the one-time reinstall, whose carry must not be missed
// (the service gives it out once), so it waits as long as a handoff does.
export const FIRST_START_CARRY_WAIT_MS = 5000;
// Set in sessionStorage before the reload a restore needs, so a restore
// reloads the page once at most.
export const CARRY_RELOADED_KEY = "app_update_carry_reloaded";

function sessionFlag(session, set) {
  try {
    if (set) session?.setItem(CARRY_RELOADED_KEY, "1");
    return session?.getItem(CARRY_RELOADED_KEY) === "1";
  } catch (_) {
    return false;
  }
}

// Resolves the Updater's result ({ tag, ok, code }) or null. Data carried
// across a reinstall is restored first, before anything reads the profile.
// A restore reloads the page: modules that read storage when they are
// imported (the runtime settings in config.js, say) ran before it. Until the
// service answers both calls, the next start asks again.
export async function takeSelfUpdateOutcome({
  appUpdate = TizenAppUpdate,
  storage = globalThis.localStorage,
  session = globalThis.sessionStorage,
  store = LocalStore,
  reload = () => globalThis.location.reload()
} = {}) {
  if (!appUpdate.isEnabled() || !storage) return null;
  const pending = store.get(UPDATE_PENDING_TAG_KEY, null);
  if (!pending && store.get(UPDATE_INSTALL_SEEN_KEY, false)) return null;
  if (!sessionFlag(session, false)) {
    const wait = pending || storage.length === 0 ? {} : { waitMs: FIRST_START_CARRY_WAIT_MS };
    const carried = await appUpdate.takeCarry(wait);
    if (carried && restoreLocalStorage(carried, storage) > 0) {
      // A page that cannot remember the reload is not reloaded: its modules
      // read the old storage until the next start, which beats a loop.
      if (sessionFlag(session, true)) {
        reload();
        // Boot stops here; the reloaded page goes on without asking again.
        return new Promise(() => {});
      }
    }
  }
  const result = await appUpdate.takeResult();
  // The snapshot was taken after the mark, so a restore brings it back.
  store.remove(UPDATE_PENDING_TAG_KEY);
  store.set(UPDATE_INSTALL_SEEN_KEY, true);
  // Without the mark this start did not follow an update it handed off: a
  // fresh install (after an earlier update of this package failed, say)
  // must not report that failure as its own. A success is still told, as
  // after a replace whose data did not come back.
  if (!pending && result && !result.ok) return null;
  return result;
}
