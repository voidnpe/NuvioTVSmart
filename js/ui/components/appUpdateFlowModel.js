import {
  errorKeyFor,
  firstFailedCheck,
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

export function createAppUpdateFlow({
  update,
  appUpdate,
  schedule = (callback, delay) => setTimeout(callback, delay),
  unschedule = (handle) => clearTimeout(handle),
  snapshot = () => snapshotLocalStorage(),
  onHandOff = () => {},
  isVisible = () => globalThis.document?.visibilityState !== "hidden"
}) {
  const listeners = new Set();
  let pollHandle = null;
  let disposed = false;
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
    const status = await appUpdate.status(state.jobId);
    if (disposed) return;
    if (status.state === "running") {
      set({ phase: FLOW_PHASES.WORKING, step: status.step, progress: status.progress });
      pollHandle = schedule(poll, POLL_MS);
    } else if (status.state === "staged") {
      set({ phase: FLOW_PHASES.STAGED, step: status.step, progress: 1 });
    } else if (status.state === "cancelled") {
      check();
    } else {
      fail(status.errorKey);
    }
  }

  async function check() {
    stopPolling();
    set({ phase: FLOW_PHASES.CHECKING, errorKey: null, jobId: null, progress: null, step: null });
    const readiness = await appUpdate.readiness();
    if (disposed) return;
    set({
      phase: readiness.ready ? FLOW_PHASES.READY : FLOW_PHASES.NOT_READY,
      mode: readiness.mode,
      checks: readiness.checks,
      failedCheck: firstFailedCheck(readiness.checks)
    });
  }

  async function start(confirmReplace) {
    set({ phase: FLOW_PHASES.WORKING, step: "resolve", progress: null });
    try {
      const job = await appUpdate.start(update.tag, { confirmReplace });
      if (disposed) return;
      set({ jobId: job.jobId });
      poll();
    } catch (error) {
      if (error?.code === "NOT_READY") {
        check();
        return;
      }
      fail(errorKeyFor(error?.code));
    }
  }

  return {
    state,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    open() {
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
        if (state.mode === "replace") await appUpdate.putCarry(update.tag, snapshot());
        await appUpdate.install(state.jobId, strings);
      } catch (error) {
        // The Updater coming to the front pauses Nuvio and its service, so
        // the answer to a started handoff can be lost: that is no failure.
        if (error?.code !== "LOST") {
          fail(errorKeyFor(error?.code));
          return;
        }
      }
      if (disposed) return;
      set({ phase: FLOW_PHASES.INSTALLING, step: "handoff" });
      // Nuvio still on screen well after the handoff: the Updater did not
      // take over. While it runs, Nuvio is paused and this never fires.
      schedule(() => {
        if (!disposed && state.step === "handoff" && isVisible()) {
          fail("update_tizen_error_updater_not_opened");
        }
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
      view.buttons =
        state.failedCheck?.id === "service"
          ? [{ key: "later", labelKey: "update_close" }]
          : [
              { key: "setup", labelKey: "update_tizen_setup" },
              { key: "later", labelKey: "update_close" }
            ];
      break;
    case FLOW_PHASES.CONFIRM_REPLACE:
      view.statusKey = "update_tizen_replace_body";
      view.noteKey = "update_tizen_replace_note";
      view.tone = "info";
      view.buttons = [
        { key: "confirm-replace", labelKey: "update_tizen_replace_confirm" },
        { key: "cancel", labelKey: "action_cancel" }
      ];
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
