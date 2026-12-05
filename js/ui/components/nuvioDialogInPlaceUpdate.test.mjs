import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = (await readFile(new URL("./nuvioDialog.js", import.meta.url), "utf8"))
  .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
  .replace(/^export /gm, "");

function fakeEl() {
  const listeners = {};
  const classes = new Set();
  let text = "";
  const el = {
    dataset: {},
    style: {},
    children: [],
    listeners,
    parentNode: null,
    // As in the DOM, setting the text drops the children.
    get textContent() {
      return text;
    },
    set textContent(value) {
      text = String(value ?? "");
      el.children.length = 0;
    },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c)
    },
    get firstChild() {
      return el.children[0] || null;
    },
    get nextSibling() {
      const siblings = el.parentNode ? el.parentNode.children : [];
      return siblings[siblings.indexOf(el) + 1] || null;
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    insertBefore(child, before) {
      child.parentNode = el;
      const index = before ? el.children.indexOf(before) : -1;
      if (index < 0) el.children.push(child);
      else el.children.splice(index, 0, child);
      return child;
    },
    removeChild(child) {
      el.children.splice(el.children.indexOf(child), 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    addEventListener: (name, fn) => (listeners[name] = fn),
    removeEventListener() {},
    setAttribute() {}
  };
  return el;
}

function mountDialog(options) {
  const keyHandlers = {};
  const documentHandlers = {};
  const document = {
    createElement: fakeEl,
    addEventListener: (name, fn) => (documentHandlers[name] = fn),
    removeEventListener() {},
    querySelector: () => null,
    body: fakeEl()
  };
  const context = vm.createContext({
    document,
    window: {
      addEventListener: (name, fn) => (keyHandlers[name] = fn),
      removeEventListener() {}
    },
    focusWithoutScroll() {},
    requestAnimationFrame() {},
    setTimeout
  });
  vm.runInContext(`${source}\nglobalThis.NuvioDialog = NuvioDialog;`, context);
  const dialog = new context.NuvioDialog(options);
  dialog.mount(fakeEl());
  return { dialog, keyHandlers, documentHandlers };
}

const backKey = () => ({ keyCode: 10009, preventDefault() {}, stopPropagation() {} });

test("setButtons replaces the buttons in place and focuses the requested one", () => {
  const { dialog } = mountDialog({ title: "t", buttons: [{ label: "a" }] });
  const actions = dialog._actionsEl;
  dialog.setButtons(
    [
      { label: "x", key: "x" },
      { label: "y", key: "y" }
    ],
    { focusIndex: 1 }
  );
  assert.equal(dialog._actionsEl, actions);
  assert.equal(actions.children.length, 2);
  assert.equal(actions.children[1].dataset.key, "y");
  assert.equal(dialog._focusedIndex, 1);
  assert.ok(actions.children[1].classList.contains("focused"));
});

test("setButtons adds an actions row to a dialog mounted without buttons", () => {
  const { dialog } = mountDialog({ title: "t" });
  assert.equal(dialog._actionsEl, null);
  dialog.setButtons([{ label: "ok" }]);
  assert.equal(dialog._actionsEl.children.length, 1);
  dialog.setButtons([]);
  assert.equal(dialog._actionsEl.children.length, 0);
});

test("setSubtitle updates or creates the subtitle under the title", () => {
  const { dialog } = mountDialog({ title: "t" });
  dialog.setSubtitle("v1.6.0");
  const panel = dialog._panel;
  assert.equal(panel.children[1], dialog._subtitleEl);
  assert.equal(dialog._subtitleEl.textContent, "v1.6.0");
  dialog.setSubtitle("v1.6.1");
  assert.equal(panel.children.filter((child) => child === dialog._subtitleEl).length, 1);
  assert.equal(dialog._subtitleEl.textContent, "v1.6.1");
});

test("a dialog that is not dismissible ignores Back until it is again", () => {
  let dismissed = 0;
  const { dialog, keyHandlers } = mountDialog({
    title: "t",
    dismissible: false,
    onDismiss: () => (dismissed += 1)
  });
  keyHandlers.keydown(backKey());
  assert.equal(dismissed, 0);
  dialog.setDismissible(true);
  keyHandlers.keydown(backKey());
  assert.equal(dismissed, 1);
});

const enterKey = (repeat = false) => ({
  keyCode: 13,
  repeat,
  preventDefault() {},
  stopPropagation() {}
});

test("an OK held from the press that changed the buttons does not act on the new ones", () => {
  const pressed = [];
  let dialog;
  const confirm = { label: "Reinstall", key: "confirm", onAction: () => pressed.push("confirm") };
  ({ dialog } = mountDialog({
    title: "t",
    buttons: [
      {
        label: "Update",
        key: "update",
        onAction: () => {
          pressed.push("update");
          dialog.setButtons([confirm]);
        }
      }
    ]
  }));
  dialog._onKey(enterKey());
  dialog._onKey(enterKey(true));
  dialog._onKey(enterKey(true));
  assert.deepEqual(pressed, ["update"]);
  dialog._onKeyUp(enterKey());
  dialog._onKey(enterKey());
  assert.deepEqual(pressed, ["update", "confirm"]);
});

test("a dialog that does not close on Ambient Mode stays, and Back still closes it", () => {
  const reasons = [];
  const { documentHandlers, keyHandlers } = mountDialog({
    title: "t",
    closesOnAmbient: false,
    onDismiss: (reason) => reasons.push(reason)
  });
  documentHandlers["nuvio:ambient-shown"]();
  assert.deepEqual(reasons, []);
  keyHandlers.keydown(backKey());
  assert.equal(reasons.length, 1);
  const closing = mountDialog({ title: "t", onDismiss: (reason) => reasons.push(reason) });
  closing.documentHandlers["nuvio:ambient-shown"]();
  assert.equal(reasons.at(-1), "ambient");
});
