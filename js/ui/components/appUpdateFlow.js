import { I18n } from "../../i18n/index.js";
import { TizenAppUpdate } from "../../platform/tizen/tizenAppUpdate.js";
import {
  clearUpdateHandedOff,
  markUpdateHandedOff
} from "../../platform/tizen/tizenAppUpdateBoot.js";
import { buildReleaseNotesContent } from "./appUpdatePrompt.js";
import { createAppUpdateFlow, FLOW_PHASES, flowView } from "./appUpdateFlowModel.js";
import { showAppUpdateReadinessDialog } from "./appUpdateReadinessDialog.js";
import { NuvioDialog } from "./nuvioDialog.js";
import { Router } from "../navigation/routerState.js";

// Tizen self-update UI: the App Update dialog with live progress, a status
// strip while the work continues hidden, and the "Updated" notice after the
// Nuvio Updater reopened the app. The steps live in appUpdateFlowModel.js.

const UPDATED_NOTICE_MS = 20000;
const STRIP_EXIT_MS = 240;
const ROUTE_CHECK_MS = 1000;
// Material "cloud_download" and "check", as Android's update banner shows them.
const DOWNLOAD_ICON =
  '<svg viewBox="0 0 24 24" focusable="false"><path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96ZM17 13l-5 5-5-5h3V9h4v4h3Z" fill="currentColor"></path></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" focusable="false"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z" fill="currentColor"></path></svg>';
// An arc that empties over the time the "Updated" notice stays (r = 16).
const RING_SVG =
  '<svg viewBox="0 0 36 36" focusable="false"><circle cx="18" cy="18" r="16"></circle></svg>';
const TIZEN_PACKAGE_PATTERN = /^NuvioTV-Tizen-.+\.wgt$/;

let active = null;

function t(key, args = [], fallback = undefined) {
  return I18n.t(key, args, fallback === undefined ? {} : { fallback });
}

// Same units as Android's Formatter.formatShortFileSize (powers of 1000).
export function formatPackageSize(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) return "";
  if (size >= 1e9) return `${(size / 1e9).toFixed(1)} GB`;
  if (size >= 1e6) return `${(size / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(size / 1e3))} kB`;
}

function versionText(tag) {
  return /^[vV]/.test(tag) ? tag : `v${tag}`;
}

export function updateVersionLabel(update) {
  const version = versionText(update.tag);
  const tizenPackage = (update.assets || []).find((asset) =>
    TIZEN_PACKAGE_PATTERN.test(asset.name)
  );
  const size = formatPackageSize(tizenPackage?.size);
  return size ? `${version} • ${size}` : version;
}

// Texts of the Nuvio Updater page, which shows while Nuvio is closed.
function updaterStrings() {
  return {
    title: t("update_tizen_updater_title"),
    titleFailed: t("update_tizen_updater_failed_title"),
    starting: t("update_tizen_updater_starting"),
    uninstalling: t("update_tizen_updater_uninstalling"),
    installing: t("update_tizen_updater_installing"),
    opening: t("update_tizen_updater_opening"),
    failed: t("update_tizen_error_install"),
    retry: t("action_retry"),
    close: t("update_close"),
    errors: {
      INSTALL_STAGING_FAILED: t("update_tizen_error_no_space"),
      INSTALL_REFUSED_AUTHOR: t("update_tizen_check_identity_mismatch"),
      DAMAGED_PACKAGE: t("update_tizen_error_damaged"),
      // The Updater's own service did not come up: nothing to do with sdbd.
      SERVICE_UNAVAILABLE: t("update_tizen_error_lost"),
      PLAN_MISSING: t("update_tizen_error_lost"),
      CARRY_MISSING: t("update_tizen_error_lost")
    }
  };
}

function createStrip(documentRef, { className = "", iconClass, iconSvg }) {
  const strip = documentRef.createElement("div");
  strip.className = `app-update-strip${className ? ` ${className}` : ""}`;
  strip.setAttribute("role", "status");
  strip.setAttribute("aria-live", "polite");
  const fill = documentRef.createElement("div");
  fill.className = "app-update-strip-fill";
  const icon = documentRef.createElement("span");
  icon.className = iconClass;
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = iconSvg;
  const text = documentRef.createElement("div");
  text.className = "app-update-strip-text";
  strip.appendChild(fill);
  strip.appendChild(icon);
  strip.appendChild(text);
  documentRef.body.appendChild(strip);
  return { strip, fill, text };
}

function removeElement(element) {
  if (element?.parentNode) element.parentNode.removeChild(element);
}

// Slides the strip away (Android's 240 ms shrink) before removing it.
function dismissStrip(element) {
  if (!element) return;
  element.classList.add("app-update-strip-exit");
  setTimeout(() => removeElement(element), STRIP_EXIT_MS);
}

// The hidden update stays out of the player's way, as Android hides its
// update banner on player routes: the strip steps aside there, and a step
// that needs the user waits until they leave the player.
export function hiddenFlowView(phase, onPlayer) {
  const needsUser = phase === FLOW_PHASES.STAGED || phase === FLOW_PHASES.ERROR;
  return { stripVisible: !onPlayer, reveal: needsUser && !onPlayer };
}

function isPlayerRoute() {
  return Router.getCurrent?.() === "player";
}

// failureCode: why the TV refused this update last time, shown first.
export function showAppUpdateFlow(
  update,
  {
    appUpdate = TizenAppUpdate,
    documentRef = globalThis.document,
    onClose,
    failureCode = null
  } = {}
) {
  if (!update || !documentRef?.body) return null;
  if (active) {
    if (active.update.tag === update.tag) {
      active.reveal();
      return active;
    }
    active.close();
  }

  const flow = createAppUpdateFlow({
    update,
    appUpdate,
    onHandOff: markUpdateHandedOff,
    onHandOffFailed: clearUpdateHandedOff
  });
  let dialog = null;
  let strip = null;
  let buttonKeys = "";
  let closed = false;
  let parts = null;
  let routeTimer = null;

  function buildContent() {
    const content = documentRef.createElement("div");
    content.className = "app-update-content";
    const version = documentRef.createElement("div");
    version.className = "app-update-version";
    version.textContent = updateVersionLabel(update);
    const status = documentRef.createElement("div");
    status.className = "app-update-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const note = documentRef.createElement("div");
    note.className = "app-update-note";
    const progress = documentRef.createElement("div");
    progress.className = "app-update-progress";
    const progressFill = documentRef.createElement("div");
    progressFill.className = "app-update-progress-fill";
    progress.appendChild(progressFill);
    const notesLabel = documentRef.createElement("div");
    notesLabel.className = "app-update-notes-label";
    notesLabel.textContent = t("update_release_notes", [], "What's new");
    const notes = buildReleaseNotesContent(update.notes, documentRef);
    [version, status, note, progress, notesLabel, notes].forEach((child) =>
      content.appendChild(child)
    );
    parts = { content, status, note, progress, progressFill, notes };
    return content;
  }

  const actions = {
    update: () => flow.update(),
    "confirm-replace": () => flow.confirmReplace(),
    cancel: () => flow.cancel(),
    install: () => flow.install(updaterStrings()),
    retry: () => flow.retry(),
    later: () => close(),
    hide: () => hide(),
    setup: () => {
      hideDialog();
      showAppUpdateReadinessDialog({
        appUpdate,
        onClose: () => {
          if (closed) return;
          reveal();
          flow.retry();
        }
      });
    }
  };

  function renderDialog(view) {
    if (!dialog || !parts) return;
    parts.status.textContent = t(view.statusKey, view.statusArgs);
    parts.status.className = `app-update-status app-update-status-${view.tone}`;
    parts.note.textContent = view.noteKey ? t(view.noteKey) : "";
    parts.note.className = `app-update-note${view.noteKey ? " app-update-note-visible" : ""}`;
    const hasProgress = view.progress !== null;
    parts.progress.className = `app-update-progress${
      hasProgress || view.busy ? " app-update-progress-visible" : ""
    }${view.busy ? " app-update-progress-busy" : ""}`;
    parts.progressFill.style.width = view.busy ? "" : `${Math.round((view.progress || 0) * 100)}%`;
    const keys = view.buttons.map((button) => button.key).join(",");
    if (keys !== buttonKeys) {
      buttonKeys = keys;
      dialog.setButtons(
        view.buttons.map((button) => ({
          key: button.key,
          label: t(button.labelKey),
          onAction: actions[button.key]
        })),
        {
          focusIndex: Math.max(
            0,
            view.buttons.findIndex((button) => button.key === view.focusKey)
          )
        }
      );
    }
    dialog.setDismissible(view.dismissible);
  }

  function renderStrip(view) {
    if (!strip) return;
    const percent = view.progress === null ? null : Math.round(view.progress * 100);
    strip.strip.classList.toggle("app-update-strip-busy", Boolean(view.busy));
    strip.fill.style.width = view.busy ? "" : `${percent || 0}%`;
    strip.text.textContent =
      percent === null
        ? `${updateVersionLabel(update)} · ${t(view.statusKey, view.statusArgs)}`
        : t("update_tizen_strip_progress", [versionText(update.tag), percent]);
  }

  // Work finished while hidden brings the dialog back for the next choice.
  function placeHidden() {
    if (!strip) return;
    const hidden = hiddenFlowView(flow.state.phase, isPlayerRoute());
    strip.strip.style.display = hidden.stripVisible ? "" : "none";
    if (hidden.reveal) reveal();
  }

  // Routes change in many places without an event, so the hidden flow looks.
  function watchRoute() {
    if (routeTimer === null) routeTimer = setInterval(placeHidden, ROUTE_CHECK_MS);
  }

  function stopWatchingRoute() {
    if (routeTimer !== null) clearInterval(routeTimer);
    routeTimer = null;
  }

  function render(state) {
    const view = flowView(state);
    renderDialog(view);
    renderStrip(view);
    placeHidden();
  }

  function showDialog() {
    buttonKeys = "";
    dialog = new NuvioDialog({
      title: t("update_title", [], "App Update"),
      widthVw: 52.1,
      panelClassName: "app-update-dialog",
      actionsClassName: "app-update-actions",
      content: buildContent(),
      onVerticalNavigate(direction) {
        const notes = parts.notes;
        const previous = notes.scrollTop;
        notes.scrollTop += direction * Math.max(120, Math.round(notes.clientHeight * 0.7));
        return notes.scrollTop !== previous;
      },
      onDismiss: (reason) => {
        dialog = null;
        // Back while the update is prepared keeps it going in the strip.
        if (flow.state.phase === FLOW_PHASES.WORKING) hide();
        else close(reason);
      }
    });
    dialog.mount(documentRef.body);
    renderDialog(flowView(flow.state));
  }

  function hideDialog() {
    const current = dialog;
    dialog = null;
    current?.destroy();
  }

  function hide() {
    hideDialog();
    if (!strip) {
      strip = createStrip(documentRef, {
        iconClass: "app-update-strip-icon",
        iconSvg: DOWNLOAD_ICON
      });
    }
    renderStrip(flowView(flow.state));
    placeHidden();
    watchRoute();
  }

  function reveal() {
    stopWatchingRoute();
    if (strip) {
      dismissStrip(strip.strip);
      strip = null;
    }
    if (!dialog) showDialog();
  }

  // reason: why the dialog went away. The screensaver taking the screen is
  // not the user's choice, so the release is still offered at the next start.
  function close(reason) {
    if (closed) return;
    closed = true;
    // A package staged and not installed would stay on the TV's storage.
    if (flow.state.phase === FLOW_PHASES.STAGED && flow.state.jobId) {
      void appUpdate.cancel(flow.state.jobId);
    }
    stopWatchingRoute();
    hideDialog();
    if (strip) dismissStrip(strip.strip);
    strip = null;
    flow.dispose();
    if (active === handle) active = null;
    if (typeof onClose === "function" && reason !== "ambient") onClose();
  }

  flow.subscribe(render);
  const handle = { update, reveal, close, flow };
  active = handle;
  showDialog();
  flow.open({ errorCode: failureCode });
  return handle;
}

// Shown once after the Nuvio Updater reopened the app on the new version.
// It never takes focus and closes by itself.
export function showUpdatedNotice({ tag, documentRef = globalThis.document } = {}) {
  if (!tag || !documentRef?.body) return null;
  const { strip, fill, text } = createStrip(documentRef, {
    className: "app-update-strip-installed",
    iconClass: "app-update-strip-check",
    iconSvg: CHECK_ICON
  });
  removeElement(fill);
  text.textContent = t("update_tizen_updated", [versionText(tag)]);
  const ring = documentRef.createElement("span");
  ring.className = "app-update-strip-ring";
  ring.setAttribute("aria-hidden", "true");
  ring.innerHTML = RING_SVG;
  ring.firstChild.firstChild.style.animationDuration = `${UPDATED_NOTICE_MS}ms`;
  strip.appendChild(ring);
  setTimeout(() => dismissStrip(strip), UPDATED_NOTICE_MS);
  return strip;
}
