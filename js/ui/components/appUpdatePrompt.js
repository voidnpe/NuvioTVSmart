import { I18n } from "../../i18n/index.js";
import { resolveHomebrewInstaller } from "../../core/update/homebrewUpdateInstaller.js";
import { NuvioDialog } from "./nuvioDialog.js";
import { composeReleaseNotes } from "../../core/update/releaseNotes.js";

let installInProgress = false;

function t(key, fallback) {
  return I18n.t(key, {}, { fallback });
}

// The section headings fork releases group their lines under.
const RELEASE_NOTE_HEADINGS = {
  Changes: ["update_release_notes_changes", "Changes"],
  "From NuvioTVSmart": ["update_release_notes_upstream", "From NuvioTVSmart"]
};

// The notes of every release this TV has not installed, up to the offered
// one, in the UI language where a release brings it.
export function buildReleaseNotesContent(update, documentRef = globalThis.document) {
  const container = documentRef.createElement("div");
  container.className = "app-update-notes";
  container.setAttribute("tabindex", "-1");

  const append = (className, text) => {
    const line = documentRef.createElement("div");
    line.className = className;
    line.textContent = text;
    container.appendChild(line);
  };
  const releases = update?.releases?.length
    ? update.releases
    : [{ tag: update?.tag, notes: update?.notes }];
  const { versions, moreCount } = composeReleaseNotes(releases, { locale: I18n.getLocale() });
  // One version needs no heading: the dialog already shows it.
  const withVersions = versions.length > 1 || moreCount > 0;
  versions.forEach((version) => {
    if (withVersions) {
      append(
        "app-update-notes-version",
        /^[vV]/.test(version.tag) ? version.tag : `v${version.tag}`
      );
    }
    version.items.forEach((item) => {
      if (item.kind === "heading") {
        const known = RELEASE_NOTE_HEADINGS[item.text];
        append("app-update-notes-heading", known ? t(known[0], known[1]) : item.text);
      } else {
        append(`app-update-notes-${item.kind}`, item.text);
      }
    });
  });
  if (moreCount > 0) {
    append("app-update-notes-more", I18n.getQuantityString("update_release_notes_more", moreCount));
  }

  if (!versions.length) {
    append(
      "app-update-notes-paragraph",
      t("update_release_notes_unavailable", "No release description is available.")
    );
  }

  return container;
}

export function showAppUpdatePrompt(
  update,
  { documentRef = globalThis.document, onClose, resolveInstaller = resolveHomebrewInstaller } = {}
) {
  if (!update || !documentRef?.body) {
    return null;
  }

  const content = documentRef.createElement("div");
  content.className = "app-update-content";

  const version = documentRef.createElement("div");
  version.className = "app-update-version";
  version.textContent = /^[vV]/.test(update.tag) ? update.tag : `v${update.tag}`;
  content.appendChild(version);

  const notesLabel = documentRef.createElement("div");
  notesLabel.className = "app-update-notes-label";
  notesLabel.textContent = t("update_release_notes", "What's new");
  content.appendChild(notesLabel);

  const notes = buildReleaseNotesContent(update, documentRef);
  content.appendChild(notes);

  const error = documentRef.createElement("div");
  error.className = "nuvio-dialog-error";

  let installer = null;
  let dialog = null;
  let closed = false;
  const notifyClosed = () => {
    if (closed) {
      return;
    }
    closed = true;
    if (typeof onClose === "function") {
      onClose();
    }
  };
  const close = () => {
    const activeDialog = dialog;
    dialog = null;
    notifyClosed();
    activeDialog?.destroy();
  };

  const install = async () => {
    if (installInProgress || !installer) {
      return;
    }
    installInProgress = true;
    error.parentNode?.removeChild(error);
    const setLabel = (text) => dialog?.setButtonLabel("install", text);
    const downloading = t("update_downloading_ellipsis", "Downloading…");
    setLabel(downloading);
    try {
      // webOS closes the app while replacing it, so this usually never resolves.
      await installer.install(({ installing, percent }) => {
        if (installing) {
          setLabel(t("update_installing_ellipsis", "Installing…"));
        } else {
          setLabel(percent === null ? downloading : `${downloading} ${percent}%`);
        }
      });
      close();
    } catch (failure) {
      console.warn("Homebrew Channel update failed", failure);
      error.textContent = t(
        "update_homebrew_failed",
        "The update could not be installed. Try again, or use Nuvio TV Installer."
      );
      content.appendChild(error);
      setLabel(t("action_retry", "Retry"));
    } finally {
      installInProgress = false;
    }
  };

  dialog = new NuvioDialog({
    title: t("update_title", "App Update"),
    subtitle: t(
      "update_installer_required",
      "Use Nuvio TV Installer to update the app on your TV."
    ),
    widthVw: 52.1,
    panelClassName: "app-update-dialog",
    actionsClassName: "app-update-actions",
    content,
    onVerticalNavigate(direction) {
      const previous = notes.scrollTop;
      notes.scrollTop += direction * Math.max(120, Math.round(notes.clientHeight * 0.7));
      return notes.scrollTop !== previous;
    },
    buttons: [
      {
        key: "ok",
        label: "OK",
        onAction: close
      }
    ],
    onDismiss: () => {
      dialog = null;
      notifyClosed();
    }
  });
  dialog.mount(documentRef.body);

  // Probe Homebrew Channel after the prompt is already visible, then upgrade it.
  if (!installInProgress) {
    resolveInstaller(update)
      .then((resolved) => {
        if (!resolved || closed) {
          return;
        }
        installer = resolved;
        dialog?.setSubtitle(
          t(
            "update_homebrew_available",
            "Install this update through Homebrew Channel. The app closes when it is done."
          )
        );
        dialog?.setButtons(
          [
            { key: "install", label: t("update_install", "Install"), onAction: install },
            { key: "close", label: t("update_close", "Close"), onAction: close }
          ],
          { actionsClassName: "app-update-actions app-update-actions-install" }
        );
      })
      .catch(() => {});
  }

  return dialog;
}
