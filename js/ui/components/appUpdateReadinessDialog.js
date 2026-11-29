import { I18n } from "../../i18n/index.js";
import {
  TIZEN_APP_UPDATE_CHECK_KEYS,
  TizenAppUpdate
} from "../../platform/tizen/tizenAppUpdate.js";
import { showAppUpdateCertificateDialog } from "./appUpdateCertificateDialog.js";
import { NuvioDialog } from "./nuvioDialog.js";

// "Updates on this TV": every condition the self-update needs, each with its
// state and, where the user has to act, how.

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" focusable="false"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z" fill="currentColor"></path></svg>';
const CROSS_ICON =
  '<svg viewBox="0 0 24 24" focusable="false"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" fill="currentColor"></path></svg>';
const INFO_ICON =
  '<svg viewBox="0 0 24 24" focusable="false"><path d="M11 7h2v2h-2zm0 4h2v6h-2zm1-9a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Z" fill="currentColor"></path></svg>';
// Checks that are not judged when they cannot apply (no certificate, unknown
// install) are left out instead of shown as skipped.
const HIDDEN_WHEN_UNKNOWN = new Set(["identity-device", "identity-matches"]);
const DEVELOPER_CHECKS = new Set(["developer-mode", "developer-ip"]);
// Checks a new certificate made on this TV fixes.
const CERTIFICATE_CHECKS = new Set(["identity", "identity-device"]);

// Offer "Create certificate" when the TV has no certificate Nuvio can use.
export function needsCertificate(checks = []) {
  return checks.some((check) => check.ok === false && CERTIFICATE_CHECKS.has(check.id));
}

function t(key, args = []) {
  return I18n.t(key, args);
}

// One row per check: { id, state: "ok"|"failed"|"info"|"skipped", text, notes }.
export function readinessRows(checks = []) {
  return checks
    .filter((check) => !(check.ok === null && HIDDEN_WHEN_UNKNOWN.has(check.id)))
    .map((check) => {
      const failKey = TIZEN_APP_UPDATE_CHECK_KEYS[check.id] || TIZEN_APP_UPDATE_CHECK_KEYS.service;
      if (check.ok === true)
        return { id: check.id, state: "ok", textKey: `${failKey}_ok`, notes: [] };
      if (check.ok === null) {
        return { id: check.id, state: "skipped", textKey: "update_tizen_check_skipped", notes: [] };
      }
      const notes = [];
      if (DEVELOPER_CHECKS.has(check.id)) notes.push("update_tizen_check_developer_steps");
      if (check.id === "developer-ip") notes.push("update_tizen_check_developer_ip_note");
      return {
        id: check.id,
        // A different certificate is not an error: the next update reinstalls once.
        state: check.id === "identity-matches" ? "info" : "failed",
        textKey: failKey,
        notes
      };
    });
}

const ICONS = { ok: CHECK_ICON, failed: CROSS_ICON, info: INFO_ICON, skipped: "" };

export function showAppUpdateReadinessDialog({
  appUpdate = TizenAppUpdate,
  documentRef = globalThis.document,
  onClose
} = {}) {
  if (!documentRef?.body) return null;
  const list = documentRef.createElement("div");
  list.className = "app-update-readiness";
  let dialog = null;
  let checking = false;

  function renderRows(rows) {
    list.textContent = "";
    rows.forEach((row) => {
      const item = documentRef.createElement("div");
      item.className = `app-update-readiness-row app-update-readiness-${row.state}`;
      const icon = documentRef.createElement("span");
      icon.className = "app-update-readiness-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = ICONS[row.state];
      const body = documentRef.createElement("div");
      body.className = "app-update-readiness-body";
      const text = documentRef.createElement("div");
      text.className = "app-update-readiness-text";
      text.textContent = t(row.textKey);
      body.appendChild(text);
      row.notes.forEach((noteKey) => {
        const note = documentRef.createElement("div");
        note.className = "app-update-readiness-note";
        note.textContent = t(noteKey);
        body.appendChild(note);
      });
      item.appendChild(icon);
      item.appendChild(body);
      list.appendChild(item);
    });
  }

  // focusKey: the button to keep focused, so a second OK on "Check again"
  // checks again instead of starting what took its place.
  async function check(focusKey = null) {
    if (checking) return;
    checking = true;
    list.className = "app-update-readiness app-update-readiness-checking";
    dialog?.setSubtitle(t("update_checking"));
    const readiness = await appUpdate.readiness();
    checking = false;
    list.className = "app-update-readiness";
    renderRows(readinessRows(readiness.checks));
    dialog?.setSubtitle(
      readiness.ready ? t("update_tizen_readiness_ready") : t("update_tizen_readiness_subtitle")
    );
    const next = buttons(needsCertificate(readiness.checks));
    const focusIndex = Math.max(
      0,
      next.findIndex((button) => button.key === focusKey)
    );
    dialog?.setButtons(next, { focusIndex });
  }

  // The certificate dialog takes this dialog's place and brings it back,
  // checked again, when it closes.
  function createCertificate() {
    const current = dialog;
    dialog = null;
    current?.destroy();
    showAppUpdateCertificateDialog({
      appUpdate,
      documentRef,
      onClose: () => showAppUpdateReadinessDialog({ appUpdate, documentRef, onClose })
    });
  }

  function buttons(offerCertificate) {
    return [
      ...(offerCertificate
        ? [
            {
              key: "certificate",
              label: t("update_tizen_cert_create"),
              onAction: () => createCertificate()
            }
          ]
        : []),
      { key: "check", label: t("update_tizen_check_again"), onAction: () => check("check") },
      {
        key: "close",
        label: t("update_close"),
        onAction: () => {
          const current = dialog;
          dialog = null;
          current?.destroy();
          if (typeof onClose === "function") onClose();
        }
      }
    ];
  }

  dialog = new NuvioDialog({
    title: t("update_tizen_readiness_title"),
    subtitle: t("update_checking"),
    widthVw: 52.1,
    panelClassName: "app-update-dialog",
    actionsClassName: "app-update-actions",
    content: list,
    buttons: buttons(false),
    onDismiss: () => {
      dialog = null;
      if (typeof onClose === "function") onClose();
    }
  });
  dialog.mount(documentRef.body);
  check();
  return dialog;
}
