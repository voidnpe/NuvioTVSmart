import {
  errorKeyFor,
  firstFailedCheck,
  knownTizenAsset,
  TIZEN_APP_UPDATE_CHECK_KEYS
} from "../../platform/tizen/tizenAppUpdate.js";
import { snapshotLocalStorage } from "../../platform/tizen/tizenAppUpdateCarry.js";

// State of the Tizen self-update dialog, without DOM, so every step can be
// tested. appUpdateFlow.js renders it.
//
// checking -> ready | not-ready -> (confirm-replace) -> working -> staged
//   -> installing; any step can end in error. Cancel and Retry go back to
//   checking.

const POLL_MS = 500;
// Verify and sign block the service for seconds on a slow TV: this many
// unanswered polls in a row are allowed before the job counts as lost.
const MAX_MISSED_POLLS = 3;

// How long Nuvio waits on screen for the Nuvio Updater to take over.
export const HANDOFF_TIMEOUT_MS = 30000;

export const FLOW_PHASES = Object.freeze({
  CHECKING: "checking",
  READY: "ready",
  NOT_READY: "not-ready",
  CONFIRM_REPLACE: "confirm-replace",
  WORKING: "working",
  STAGED: "staged",
  INSTALLING: "installing",
  ERROR: "error"
});

// Calls back once the page is visible again.
function whenVisible(callback) {
  const documentRef = globalThis.document;
  if (!documentRef?.addEventListener) return;
  const onChange = () => {
    if (documentRef.visibilityState === "hidden") return;
    documentRef.removeEventListener("visibilitychange", onChange);
    callback();
  };
  documentRef.addEventListener("visibilitychange", onChange);
}

export function createAppUpdateFlow({
  update,
  appUpdate,
  schedule = (callback, delay) => setTimeout(callback, delay),
  unschedule = (handle) => clearTimeout(handle),
  snapshot = () => snapshotLocalStorage(),
  onHandOff = () => {},
  onHandOffFailed = () => {},
  isVisible = () => globalThis.document?.visibilityState !== "hidden",
  onVisible = whenVisible
}) {
  const listeners = new Set();
  let pollHandle = null;
  let disposed = false;
  let missedPolls = 0;
  // Starts still waiting for the service: an answer to an earlier one that
  // Cancel overtook is only cancelled when no later start is on its way,
  // since the service hands that later start the same job.
  let startsInFlight = 0;
  // Bumped by every check and start: an answer that comes back for an
  // earlier one, after Cancel or Retry, is dropped.
  let generation = 0;
  const state = {
    phase: FLOW_PHASES.CHECKING,
    mode: null,
    checks: [],
    failedCheck: null,
    jobId: null,
    step: null,
    progress: null,
    errorKey: null
  };

  function set(changes) {
    Object.assign(state, changes);
    listeners.forEach((listener) => listener(state));
  }

  function stopPolling() {
    if (pollHandle !== null) unschedule(pollHandle);
    pollHandle = null;
  }

  function fail(errorKey) {
    stopPolling();
    set({ phase: FLOW_PHASES.ERROR, errorKey: errorKey || errorKeyFor("LOST") });
  }

  async function poll() {
    pollHandle = null;
    if (disposed || !state.jobId) return;
    const current = generation;
    const status = await appUpdate.status(state.jobId);
    if (disposed || current !== generation) return;
    if (status.answered === false && (missedPolls += 1) < MAX_MISSED_POLLS) {
      pollHandle = schedule(poll, POLL_MS);
      return;
    }
    missedPolls = 0;
    // The job's own mode decides about the reinstall, not an earlier check.
    const mode = status.mode || state.mode;
    if (status.state === "running") {
      set({ phase: FLOW_PHASES.WORKING, step: status.step, progress: status.progress, mode });
      pollHandle = schedule(poll, POLL_MS);
    } else if (status.state === "staged") {
      set({ phase: FLOW_PHASES.STAGED, step: status.step, progress: 1, mode });
    } else if (status.state === "cancelled" || status.errorCode === "NOT_READY") {
      // NOT_READY: the TV changed under the job (its identity went away);
      // the checks name what is missing now.
      check();
    } else {
      fail(status.errorKey);
    }
  }

  async function check() {
    stopPolling();
    const current = ++generation;
    set({ phase: FLOW_PHASES.CHECKING, errorKey: null, jobId: null, progress: null, step: null });
    const readiness = await appUpdate.readiness();
    if (disposed || current !== generation) return;
    set({
      phase: readiness.ready ? FLOW_PHASES.READY : FLOW_PHASES.NOT_READY,
      mode: readiness.mode,
      checks: readiness.checks,
      failedCheck: firstFailedCheck(readiness.checks)
    });
  }

  async function start(confirmReplace) {
    const current = ++generation;
    set({ phase: FLOW_PHASES.WORKING, step: "resolve", progress: null });
    missedPolls = 0;
    startsInFlight += 1;
    try {
      let job;
      try {
        job = await appUpdate.start(update.tag, {
          confirmReplace,
          known: knownTizenAsset(update)
        });
      } finally {
        startsInFlight -= 1;
      }
      if (current !== generation) {
        // Cancelled while the service was still starting the job.
        if (startsInFlight === 0) await appUpdate.cancel(job.jobId);
        return;
      }
      if (disposed) return;
      set({ jobId: job.jobId, mode: job.mode || state.mode });
      poll();
    } catch (error) {
      if (disposed || current !== generation) return;
      if (error?.code === "NOT_READY") {
        check();
        return;
      }
      // The service has a job that replaces the install: confirm it first.
      if (error?.code === "REPLACE_NOT_CONFIRMED") {
        set({ phase: FLOW_PHASES.CONFIRM_REPLACE, mode: "replace" });
        return;
      }
      fail(errorKeyFor(error?.code));
    }
  }

  // The handoff did not end Nuvio: the Updater failed (its reason is in its
  // result) or never came up.
  async function checkHandOff() {
    if (disposed || state.step !== "handoff") return;
    let result = null;
    try {
      result = await appUpdate.takeResult();
    } catch (_) {
      result = null;
    }
    if (disposed || state.step !== "handoff") return;
    onHandOffFailed();
    fail(
      result && result.ok === false
        ? errorKeyFor(result.code)
        : "update_tizen_error_updater_not_opened"
    );
  }

  return {
    state,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    // errorCode: why the last update failed on the TV, shown before anything
    // else; Retry then checks the TV.
    open({ errorCode = null } = {}) {
      if (errorCode) {
        set({ phase: FLOW_PHASES.ERROR, errorKey: errorKeyFor(errorCode) });
        return Promise.resolve();
      }
      return check();
    },

    // The Update button: a reinstall is confirmed first.
    update() {
      if (state.mode === "replace") {
        set({ phase: FLOW_PHASES.CONFIRM_REPLACE });
        return Promise.resolve();
      }
      return start(false);
    },

    confirmReplace() {
      return start(true);
    },

    async cancel() {
      stopPolling();
      if (state.jobId) await appUpdate.cancel(state.jobId);
      return check();
    },

    retry() {
      return check();
    },

    // `strings` are the Nuvio Updater page's texts in the app's language.
    async install(strings) {
      if (state.phase !== FLOW_PHASES.STAGED) return;
      set({ phase: FLOW_PHASES.INSTALLING, step: "install" });
      try {
        // Marked before the snapshot, so the mark also survives a reinstall.
        onHandOff(update.tag);
        if (state.mode === "replace") await appUpdate.putCarry(state.jobId, snapshot());
        await appUpdate.install(state.jobId, strings);
      } catch (error) {
        // The Updater coming to the front pauses Nuvio and its service, so
        // the answer to a started handoff can be lost: that is no failure.
        // A LOST the service did answer (it restarted and lost the job) is.
        if (!(error?.code === "LOST" && error.answered === false)) {
          onHandOffFailed();
          fail(errorKeyFor(error?.code));
          return;
        }
      }
      if (disposed) return;
      set({ phase: FLOW_PHASES.INSTALLING, step: "handoff" });
      // Nuvio still on screen well after the handoff: the Updater did not
      // take over, or it failed and the user came back. While it runs,
      // Nuvio is paused and this does not fire.
      schedule(() => {
        if (isVisible()) checkHandOff();
        else onVisible(checkHandOff);
      }, HANDOFF_TIMEOUT_MS);
    },

    dispose() {
      disposed = true;
      stopPolling();
      listeners.clear();
    }
  };
}

function checkMessageKey(check) {
  return (check && TIZEN_APP_UPDATE_CHECK_KEYS[check.id]) || TIZEN_APP_UPDATE_CHECK_KEYS.service;
}

// What the dialog shows for a state: a status line (i18n key and args), its
// tone, the progress (0..1 or null), the buttons and whether Back closes it.
export function flowView(state) {
  const view = {
    statusKey: "update_checking",
    statusArgs: [],
    noteKey: null,
    tone: "normal",
    progress: null,
    // Work under way that has no percentage: an indeterminate bar.
    busy: false,
    buttons: [],
    // The button focused when the buttons change; null for the first.
    focusKey: null,
    dismissible: true
  };
  switch (state.phase) {
    case FLOW_PHASES.READY:
      view.statusKey =
        state.mode === "replace"
          ? TIZEN_APP_UPDATE_CHECK_KEYS["identity-matches"]
          : "update_available";
      view.tone = state.mode === "replace" ? "info" : "normal";
      view.buttons = [
        { key: "update", labelKey: "update_download" },
        { key: "later", labelKey: "update_close" }
      ];
      break;
    case FLOW_PHASES.NOT_READY:
      view.statusKey = checkMessageKey(state.failedCheck);
      view.tone = "error";
      if (state.failedCheck?.id === "service") {
        view.buttons = [{ key: "later", labelKey: "update_close" }];
      } else if (state.failedCheck?.id === "service-unreachable") {
        view.buttons = [
          { key: "retry", labelKey: "action_retry" },
          { key: "later", labelKey: "update_close" }
        ];
      } else {
        view.buttons = [
          { key: "setup", labelKey: "update_tizen_setup" },
          { key: "later", labelKey: "update_close" }
        ];
      }
      break;
    case FLOW_PHASES.CONFIRM_REPLACE:
      view.statusKey = "update_tizen_replace_body";
      view.noteKey = "update_tizen_replace_note";
      view.tone = "info";
      view.buttons = [
        { key: "confirm-replace", labelKey: "update_tizen_replace_confirm" },
        { key: "cancel", labelKey: "action_cancel" }
      ];
      // A held or repeated OK from Update must not confirm the reinstall.
      view.focusKey = "cancel";
      break;
    case FLOW_PHASES.WORKING:
      if (state.step === "download" && state.progress !== null) {
        view.statusKey = "update_downloading_progress";
        view.statusArgs = [Math.round(state.progress * 100)];
      } else if (state.step === "verify" || state.step === "sign") {
        view.statusKey = "update_tizen_preparing";
      } else {
        view.statusKey = "update_preparing_download";
      }
      view.progress = state.step === "download" ? state.progress : null;
      view.busy = view.progress === null;
      view.buttons = [
        { key: "hide", labelKey: "update_tizen_hide" },
        { key: "cancel", labelKey: "action_cancel" }
      ];
      break;
    case FLOW_PHASES.STAGED:
      view.statusKey = "update_ready_closes_and_reopens";
      view.progress = 1;
      view.buttons = [
        { key: "install", labelKey: "update_install" },
        { key: "later", labelKey: "update_close" }
      ];
      break;
    case FLOW_PHASES.INSTALLING:
      view.statusKey =
        state.step === "handoff" ? "update_tizen_opening_updater" : "update_tizen_installing";
      view.busy = true;
      view.dismissible = false;
      break;
    case FLOW_PHASES.ERROR:
      view.statusKey = state.errorKey || "update_tizen_error_lost";
      view.tone = "error";
      view.buttons = [
        { key: "retry", labelKey: "action_retry" },
        { key: "later", labelKey: "update_close" }
      ];
      break;
    default:
      view.busy = state.phase === FLOW_PHASES.CHECKING;
      view.buttons = [{ key: "later", labelKey: "update_close" }];
  }
  return view;
}
