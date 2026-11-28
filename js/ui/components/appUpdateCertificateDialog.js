import { QrCodeGenerator } from "../../core/qr/qrCodeGenerator.js";
import { I18n } from "../../i18n/index.js";
import { TizenAppUpdate } from "../../platform/tizen/tizenAppUpdate.js";
import { NuvioDialog } from "./nuvioDialog.js";

// "Create a signing certificate": a QR code of the page the Plugin Service
// serves for the Samsung sign-in (services/tizen/app-update/sign-in.cjs),
// and the sign-in's progress while the user finishes it on their phone.

const POLL_MS = 1500;
// Status calls that may fail in a row before the sign-in counts as lost.
const LOST_POLLS_ALLOWED = 3;
const QR_SIZE = 336;

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" focusable="false"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z" fill="currentColor"></path></svg>';
const CROSS_ICON =
  '<svg viewBox="0 0 24 24" focusable="false"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" fill="currentColor"></path></svg>';

// Sign-in error code -> message key; unknown codes read as Samsung's refusal.
const ERROR_KEYS = Object.freeze({
  KEYGEN_UNAVAILABLE: "update_tizen_cert_unsupported",
  NO_NETWORK: "update_tizen_cert_no_network",
  SDB_UNREACHABLE: "update_tizen_check_sdbd",
  PORT_BUSY: "update_tizen_cert_port_busy",
  CERT_REQUEST_FAILED: "update_tizen_cert_request_failed",
  CERT_SAVE_FAILED: "update_tizen_cert_save_failed",
  LOST: "update_tizen_check_service_unreachable"
});

function t(key, args = []) {
  return I18n.t(key, args);
}

// The phone page's texts, in the app's language.
export function phonePageStrings(translate = t) {
  return {
    title: translate("update_tizen_cert_title"),
    stepSignIn: translate("update_tizen_cert_page_sign_in_step"),
    signIn: translate("update_tizen_cert_page_sign_in"),
    stepPaste: translate("update_tizen_cert_page_paste_step"),
    paste: translate("update_tizen_cert_page_paste"),
    submit: translate("update_tizen_cert_page_submit"),
    invalid: translate("update_tizen_cert_page_invalid"),
    creating: translate("update_tizen_cert_page_creating"),
    closed: translate("update_tizen_cert_page_closed")
  };
}

// What the dialog shows for a sign-in state:
// { tone: "waiting"|"busy"|"ok"|"error", textKey, textArgs, showQr, buttons, polling }.
export function certificateView(session = {}) {
  const state = session.state || "failed";
  if (state === "starting") {
    return {
      tone: "busy",
      textKey: "update_tizen_updater_starting",
      textArgs: [],
      showQr: false,
      buttons: ["cancel"],
      polling: false
    };
  }
  if (state === "waiting") {
    return {
      tone: "waiting",
      textKey: "update_tizen_cert_waiting",
      textArgs: [],
      showQr: true,
      buttons: ["cancel"],
      polling: true
    };
  }
  if (state === "creating") {
    return {
      tone: "busy",
      textKey: "update_tizen_cert_creating",
      textArgs: [session.email || ""],
      showQr: false,
      buttons: ["cancel"],
      polling: true
    };
  }
  if (state === "done") {
    return {
      tone: "ok",
      textKey: "update_tizen_cert_done",
      textArgs: [],
      showQr: false,
      buttons: ["done"],
      polling: false
    };
  }
  if (state === "expired") {
    return {
      tone: "error",
      textKey: "update_tizen_cert_expired",
      textArgs: [],
      showQr: false,
      buttons: ["retry", "close"],
      polling: false
    };
  }
  const textKey = ERROR_KEYS[session.errorCode] || "update_tizen_cert_failed";
  return {
    tone: "error",
    textKey,
    textArgs: [],
    showQr: false,
    // Trying again cannot help a TV that has no way to make keys.
    buttons: session.errorCode === "KEYGEN_UNAVAILABLE" ? ["close"] : ["retry", "close"],
    polling: false
  };
}

const BUTTON_LABELS = {
  cancel: "action_cancel",
  done: "update_close",
  retry: "action_retry",
  close: "update_close"
};

// Follows one sign-in for the dialog: starts it, polls while the phone
// works, and ends it when the dialog closes. onSession(session) gets every
// state worth showing.
export function createCertificateSession({
  appUpdate,
  onSession,
  schedule = setTimeout,
  unschedule = clearTimeout
}) {
  let pollTimer = null;
  let closed = false;
  let lostPolls = 0;

  function stopPolling() {
    if (pollTimer) unschedule(pollTimer);
    pollTimer = null;
  }

  function show(session) {
    if (closed) return;
    onSession(session);
    stopPolling();
    if (certificateView(session).polling) pollTimer = schedule(poll, POLL_MS);
  }

  async function poll() {
    pollTimer = null;
    const session = await appUpdate.identityStatus();
    if (closed) return;
    // A busy service can miss a call while the phone page is still open.
    if (session.errorCode === "LOST" && lostPolls < LOST_POLLS_ALLOWED) {
      lostPolls += 1;
      pollTimer = schedule(poll, POLL_MS);
      return;
    }
    lostPolls = 0;
    // Given up on: the page must not stay open behind the error.
    if (session.errorCode === "LOST") appUpdate.cancelIdentity();
    show(session);
  }

  async function begin() {
    stopPolling();
    lostPolls = 0;
    show({ state: "starting" });
    const session = await appUpdate.beginIdentity(phonePageStrings());
    // Closed while the keys were being made: the page opened for nobody.
    if (closed) {
      appUpdate.cancelIdentity();
      return;
    }
    show(session);
  }

  function close({ cancel }) {
    if (closed) return;
    closed = true;
    stopPolling();
    if (cancel) appUpdate.cancelIdentity();
  }

  return { begin, close };
}

export function showAppUpdateCertificateDialog({
  appUpdate = TizenAppUpdate,
  documentRef = globalThis.document,
  qrCode = QrCodeGenerator,
  onClose
} = {}) {
  if (!documentRef?.body) return null;
  let dialog = null;
  let phoneUrl = null;
  let closed = false;
  let shownButtons = "cancel";

  const wrap = documentRef.createElement("div");
  wrap.className = "app-update-cert";
  const canvas = documentRef.createElement("canvas");
  canvas.className = "app-update-cert-qr";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", t("update_tizen_cert_scan"));
  const copy = documentRef.createElement("div");
  copy.className = "app-update-cert-copy";
  const scan = documentRef.createElement("div");
  scan.className = "app-update-cert-scan";
  scan.textContent = t("update_tizen_cert_scan");
  const steps = documentRef.createElement("div");
  steps.className = "app-update-cert-steps";
  steps.textContent = t("update_tizen_cert_steps");
  const network = documentRef.createElement("div");
  network.className = "app-update-cert-network";
  network.textContent = t("update_tizen_cert_network");
  const status = documentRef.createElement("div");
  status.className = "app-update-cert-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const statusIcon = documentRef.createElement("span");
  statusIcon.className = "app-update-cert-status-icon";
  statusIcon.setAttribute("aria-hidden", "true");
  const statusText = documentRef.createElement("span");
  statusText.className = "app-update-cert-status-text";
  status.appendChild(statusIcon);
  status.appendChild(statusText);
  copy.appendChild(scan);
  copy.appendChild(steps);
  copy.appendChild(network);
  copy.appendChild(status);
  wrap.appendChild(canvas);
  wrap.appendChild(copy);

  function drawQr(url) {
    if (!url || url === phoneUrl) return;
    phoneUrl = url;
    try {
      qrCode.generate(canvas, url, QR_SIZE);
    } catch (error) {
      console.warn("[appUpdate] QR generation failed", error);
    }
  }

  function buttonsFor(view) {
    return view.buttons.map((key) => ({
      key,
      label: t(BUTTON_LABELS[key]),
      onAction: () => {
        if (key === "retry") {
          sessionFollower.begin();
          return;
        }
        const current = dialog;
        dialog = null;
        current?.destroy();
        close({ cancel: key === "cancel" });
      }
    }));
  }

  function render(session) {
    if (closed) return;
    const view = certificateView(session);
    drawQr(session.phoneUrl);
    wrap.className = `app-update-cert app-update-cert-${view.tone}${view.showQr ? "" : " app-update-cert-qr-off"}`;
    statusIcon.innerHTML =
      view.tone === "ok" ? CHECK_ICON : view.tone === "error" ? CROSS_ICON : "";
    statusText.textContent = t(view.textKey, view.textArgs);
    // Polling must not move the focus: buttons change only with the view.
    const buttonKeys = view.buttons.join(",");
    if (buttonKeys !== shownButtons) {
      shownButtons = buttonKeys;
      dialog?.setButtons(buttonsFor(view));
    }
  }

  const sessionFollower = createCertificateSession({ appUpdate, onSession: render });

  function close({ cancel }) {
    if (closed) return;
    closed = true;
    sessionFollower.close({ cancel });
    if (typeof onClose === "function") onClose();
  }

  dialog = new NuvioDialog({
    title: t("update_tizen_cert_title"),
    widthVw: 62.5,
    panelClassName: "app-update-dialog",
    actionsClassName: "app-update-actions",
    content: wrap,
    buttons: buttonsFor(certificateView({ state: "starting" })),
    // The user is on the phone, away from the remote, for longer than
    // Ambient Mode waits; closing would end the sign-in.
    closesOnAmbient: false,
    onDismiss: () => {
      dialog = null;
      close({ cancel: true });
    }
  });
  dialog.mount(documentRef.body);
  sessionFollower.begin();
  return dialog;
}
