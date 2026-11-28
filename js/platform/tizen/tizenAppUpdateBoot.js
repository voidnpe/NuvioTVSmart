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

// Resolves the Updater's result ({ tag, ok, code }) or null. Data carried
// across a reinstall is restored first, before anything reads the profile.
export async function takeSelfUpdateOutcome({
  appUpdate = TizenAppUpdate,
  storage = globalThis.localStorage,
  store = LocalStore
} = {}) {
  if (!appUpdate.isEnabled() || !storage) return null;
  const pending = store.get(UPDATE_PENDING_TAG_KEY, null);
  if (!pending && store.get(UPDATE_INSTALL_SEEN_KEY, false)) return null;
  const carried = await appUpdate.takeCarry();
  if (carried) restoreLocalStorage(carried, storage);
  // The snapshot was taken after the mark, so a restore brings it back.
  store.remove(UPDATE_PENDING_TAG_KEY);
  store.set(UPDATE_INSTALL_SEEN_KEY, true);
  return appUpdate.takeResult();
}
