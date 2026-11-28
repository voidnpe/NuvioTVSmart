import assert from "node:assert/strict";
import test from "node:test";

const storageMap = new Map();
globalThis.localStorage = {
  getItem: (key) => (storageMap.has(String(key)) ? storageMap.get(String(key)) : null),
  setItem: (key, value) => storageMap.set(String(key), String(value)),
  removeItem: (key) => storageMap.delete(String(key))
};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  navigator: { language: "en-US", languages: ["en-US"] }
};

const { createAppUpdateFlow, flowView, FLOW_PHASES } = await import("./appUpdateFlowModel.js");

const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeAppUpdate({ readiness, statuses = [], startError = null, installError = null } = {}) {
  const calls = [];
  const queue = [...statuses];
  return {
    calls,
    readiness: async () => {
      calls.push(["readiness"]);
      return readiness || { ready: true, mode: "update", checks: [] };
    },
    start: async (tag, options) => {
      calls.push(["start", tag, options]);
      if (startError) throw startError;
      return { jobId: "job-1", state: "running" };
    },
    status: async (jobId) => {
      calls.push(["status", jobId]);
      return queue.length > 1 ? queue.shift() : queue[0];
    },
    cancel: async (jobId) => {
      calls.push(["cancel", jobId]);
      return true;
    },
    putCarry: async (tag, data) => calls.push(["putCarry", tag, data]),
    install: async (jobId, strings) => {
      calls.push(["install", jobId, strings]);
      if (installError) throw installError;
      return { state: "handed-off" };
    }
  };
}

function manualScheduler() {
  const pending = [];
  return {
    schedule: (callback) => {
      pending.push(callback);
      return pending.length;
    },
    unschedule: () => {},
    runNext: async () => {
      const callback = pending.shift();
      if (callback) await callback();
      await tick();
    },
    get size() {
      return pending.length;
    }
  };
}

const update = { tag: "1.6.0" };
const labels = (view) => view.buttons.map((button) => button.key);

test("a ready TV offers Update and Later", async () => {
  const flow = createAppUpdateFlow({ update, appUpdate: fakeAppUpdate() });
  assert.equal(flow.state.phase, FLOW_PHASES.CHECKING);
  assert.deepEqual(labels(flowView(flow.state)), ["later"]);
  await flow.open();
  assert.equal(flow.state.phase, FLOW_PHASES.READY);
  const view = flowView(flow.state);
  assert.deepEqual(labels(view), ["update", "later"]);
  assert.equal(view.statusKey, "update_available");
});

test("a TV that is not ready names the first failing check and offers setup", async () => {
  const flow = createAppUpdateFlow({
    update,
    appUpdate: fakeAppUpdate({
      readiness: {
        ready: false,
        mode: null,
        checks: [
          { id: "developer-mode", ok: true },
          { id: "developer-ip", ok: false },
          { id: "sdbd", ok: null }
        ]
      }
    })
  });
  await flow.open();
  const view = flowView(flow.state);
  assert.equal(flow.state.phase, FLOW_PHASES.NOT_READY);
  assert.equal(view.statusKey, "update_tizen_check_developer_ip");
  assert.equal(view.tone, "error");
  assert.deepEqual(labels(view), ["setup", "later"]);
});

test("a TV without the service only offers Close", async () => {
  const flow = createAppUpdateFlow({
    update,
    appUpdate: fakeAppUpdate({
      readiness: { ready: false, mode: null, checks: [{ id: "service", ok: false }] }
    })
  });
  await flow.open();
  assert.deepEqual(labels(flowView(flow.state)), ["later"]);
  assert.equal(flowView(flow.state).statusKey, "update_tizen_check_service");
});

test("working polls and reports download progress, then reaches staged", async () => {
  const scheduler = manualScheduler();
  const appUpdate = fakeAppUpdate({
    statuses: [
      { state: "running", step: "download", progress: 0.42 },
      { state: "running", step: "sign", progress: 1 },
      { state: "staged", step: "staged", progress: 1 }
    ]
  });
  const flow = createAppUpdateFlow({ update, appUpdate, ...scheduler });
  await flow.open();
  await flow.update();
  await tick();
  let view = flowView(flow.state);
  assert.equal(view.statusKey, "update_downloading_progress");
  assert.deepEqual(view.statusArgs, [42]);
  assert.equal(view.progress, 0.42);
  assert.deepEqual(labels(view), ["hide", "cancel"]);
  await scheduler.runNext();
  assert.equal(flowView(flow.state).statusKey, "update_tizen_preparing");
  await scheduler.runNext();
  view = flowView(flow.state);
  assert.equal(flow.state.phase, FLOW_PHASES.STAGED);
  assert.equal(view.statusKey, "update_ready_closes_and_reopens");
  assert.deepEqual(labels(view), ["install", "later"]);
});

test("a reinstall asks first and starts with confirmReplace", async () => {
  const appUpdate = fakeAppUpdate({
    readiness: { ready: true, mode: "replace", checks: [{ id: "identity-matches", ok: false }] },
    statuses: [{ state: "staged" }]
  });
  const flow = createAppUpdateFlow({ update, appUpdate });
  await flow.open();
  assert.equal(flowView(flow.state).statusKey, "update_tizen_check_identity_mismatch");
  await flow.update();
  assert.equal(flow.state.phase, FLOW_PHASES.CONFIRM_REPLACE);
  assert.deepEqual(labels(flowView(flow.state)), ["confirm-replace", "cancel"]);
  assert.equal(flowView(flow.state).noteKey, "update_tizen_replace_note");
  assert.ok(!appUpdate.calls.some((call) => call[0] === "start"));
  await flow.confirmReplace();
  await tick();
  assert.deepEqual(
    appUpdate.calls.find((call) => call[0] === "start"),
    ["start", "1.6.0", { confirmReplace: true }]
  );
});

test("install carries the data first on a reinstall and cannot be dismissed", async () => {
  const appUpdate = fakeAppUpdate({
    readiness: { ready: true, mode: "replace", checks: [] },
    statuses: [{ state: "staged" }]
  });
  const flow = createAppUpdateFlow({ update, appUpdate, snapshot: () => "SNAPSHOT" });
  await flow.open();
  await flow.confirmReplace();
  await tick();
  const installing = flow.install({ title: "Updating Nuvio" });
  assert.equal(flow.state.phase, FLOW_PHASES.INSTALLING);
  assert.equal(flowView(flow.state).dismissible, false);
  assert.deepEqual(flowView(flow.state).buttons, []);
  await installing;
  const names = appUpdate.calls.map((call) => call[0]);
  assert.ok(names.indexOf("putCarry") < names.indexOf("install"));
  assert.deepEqual(
    appUpdate.calls.find((call) => call[0] === "putCarry"),
    ["putCarry", "1.6.0", "SNAPSHOT"]
  );
});

test("an install the TV refuses shows its reason with Retry", async () => {
  const appUpdate = fakeAppUpdate({
    statuses: [{ state: "staged" }],
    installError: Object.assign(new Error("refused"), { code: "INSTALL_REFUSED_CERT" })
  });
  const flow = createAppUpdateFlow({ update, appUpdate });
  await flow.open();
  await flow.update();
  await tick();
  await flow.install({});
  const view = flowView(flow.state);
  assert.equal(view.statusKey, "update_tizen_error_install");
  assert.deepEqual(labels(view), ["retry", "later"]);
  await flow.retry();
  assert.equal(flow.state.phase, FLOW_PHASES.READY);
});

test("a lost job becomes a retryable error", async () => {
  const flow = createAppUpdateFlow({
    update,
    appUpdate: fakeAppUpdate({
      statuses: [{ state: "lost", errorKey: "update_tizen_error_lost" }]
    })
  });
  await flow.open();
  await flow.update();
  await tick();
  assert.equal(flow.state.phase, FLOW_PHASES.ERROR);
  assert.equal(flowView(flow.state).statusKey, "update_tizen_error_lost");
});

test("cancel stops polling and checks the TV again", async () => {
  const scheduler = manualScheduler();
  const appUpdate = fakeAppUpdate({
    statuses: [{ state: "running", step: "download", progress: 0.1 }]
  });
  const flow = createAppUpdateFlow({ update, appUpdate, ...scheduler });
  await flow.open();
  await flow.update();
  await tick();
  await flow.cancel();
  assert.deepEqual(
    appUpdate.calls.find((call) => call[0] === "cancel"),
    ["cancel", "job-1"]
  );
  assert.equal(flow.state.phase, FLOW_PHASES.READY);
});

test("a start refused as not ready goes back to the checks", async () => {
  const flow = createAppUpdateFlow({
    update,
    appUpdate: fakeAppUpdate({ startError: Object.assign(new Error("x"), { code: "NOT_READY" }) })
  });
  await flow.open();
  await flow.update();
  await tick();
  assert.equal(flow.state.phase, FLOW_PHASES.READY);
});

test("work without a percentage shows as busy, a download as its percentage", () => {
  assert.equal(flowView({ phase: FLOW_PHASES.CHECKING }).busy, true);
  assert.equal(
    flowView({ phase: FLOW_PHASES.WORKING, step: "resolve", progress: null }).busy,
    true
  );
  assert.equal(flowView({ phase: FLOW_PHASES.WORKING, step: "sign", progress: null }).busy, true);
  const download = flowView({ phase: FLOW_PHASES.WORKING, step: "download", progress: 0.4 });
  assert.equal(download.busy, false);
  assert.equal(download.progress, 0.4);
  assert.equal(flowView({ phase: FLOW_PHASES.READY }).busy, false);
  assert.equal(flowView({ phase: FLOW_PHASES.INSTALLING, step: "install" }).busy, true);
});

async function handedOff({ installError = null, visible = true } = {}) {
  const clock = manualScheduler();
  const appUpdate = fakeAppUpdate({ statuses: [{ state: "staged" }], installError });
  const flow = createAppUpdateFlow({
    update,
    appUpdate,
    schedule: clock.schedule,
    unschedule: clock.unschedule,
    isVisible: () => visible
  });
  await flow.open();
  await flow.update();
  await clock.runNext();
  await flow.install({});
  return { flow, clock };
}

test("after the handoff the dialog says the Nuvio Updater is opening", async () => {
  const { flow } = await handedOff();
  const view = flowView(flow.state);
  assert.equal(flow.state.phase, FLOW_PHASES.INSTALLING);
  assert.equal(view.statusKey, "update_tizen_opening_updater");
  assert.equal(view.busy, true);
});

test("an answer lost to the Updater taking over is no failure", async () => {
  const { flow, clock } = await handedOff({
    installError: Object.assign(new Error("lost"), { code: "LOST" }),
    visible: false
  });
  assert.equal(flowView(flow.state).statusKey, "update_tizen_opening_updater");
  await clock.runNext();
  assert.equal(flow.state.phase, FLOW_PHASES.INSTALLING);
});

test("Nuvio still on screen long after the handoff says the Updater did not open", async () => {
  const { flow, clock } = await handedOff();
  await clock.runNext();
  const view = flowView(flow.state);
  assert.equal(view.statusKey, "update_tizen_error_updater_not_opened");
  assert.deepEqual(labels(view), ["retry", "later"]);
});
