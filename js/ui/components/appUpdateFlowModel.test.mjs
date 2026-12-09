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

function fakeAppUpdate({
  readiness,
  statuses = [],
  startError = null,
  installError = null,
  job = { jobId: "job-1", state: "running" },
  result = null
} = {}) {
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
      return job;
    },
    status: async (jobId) => {
      calls.push(["status", jobId]);
      return queue.length > 1 ? queue.shift() : queue[0];
    },
    cancel: async (jobId) => {
      calls.push(["cancel", jobId]);
      return true;
    },
    putCarry: async (jobId, data) => calls.push(["putCarry", jobId, data]),
    takeResult: async () => {
      calls.push(["takeResult"]);
      return result;
    },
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
    ["start", "1.6.0", { confirmReplace: true, known: null }]
  );
  // Focus starts on Cancel: a held OK from Update does not confirm.
  await flow.retry();
  await flow.update();
  assert.equal(flowView(flow.state).focusKey, "cancel");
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
    ["putCarry", "job-1", "SNAPSHOT"]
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

test("cancel while the service is still starting the job cancels that job", async () => {
  const scheduler = manualScheduler();
  const appUpdate = fakeAppUpdate({
    statuses: [{ state: "running", step: "download", progress: 0.1 }]
  });
  let startAnswered;
  appUpdate.start = (tag, options) => {
    appUpdate.calls.push(["start", tag, options]);
    return new Promise((resolve) => {
      startAnswered = () => resolve({ jobId: "job-1", state: "running" });
    });
  };
  const flow = createAppUpdateFlow({ update, appUpdate, ...scheduler });
  await flow.open();
  const starting = flow.update();
  assert.equal(flow.state.phase, FLOW_PHASES.WORKING);
  await flow.cancel();
  assert.equal(flow.state.phase, FLOW_PHASES.READY);
  startAnswered();
  await starting;
  await tick();
  assert.deepEqual(
    appUpdate.calls.find((call) => call[0] === "cancel"),
    ["cancel", "job-1"]
  );
  assert.equal(flow.state.phase, FLOW_PHASES.READY);
  assert.equal(flow.state.jobId, null);
  assert.equal(
    appUpdate.calls.some((call) => call[0] === "status"),
    false
  );
  assert.equal(scheduler.size, 0);
});

test("a status answer that comes back after Cancel is dropped", async () => {
  const scheduler = manualScheduler();
  const appUpdate = fakeAppUpdate();
  let statusAnswered;
  appUpdate.status = () =>
    new Promise((resolve) => {
      statusAnswered = () => resolve({ state: "staged", step: "staged", progress: 1 });
    });
  const flow = createAppUpdateFlow({ update, appUpdate, ...scheduler });
  await flow.open();
  await flow.update();
  await flow.cancel();
  statusAnswered();
  await tick();
  assert.equal(flow.state.phase, FLOW_PHASES.READY);
});

test("a service that does not answer offers Retry", async () => {
  const appUpdate = fakeAppUpdate({
    readiness: { ready: false, mode: null, checks: [{ id: "service-unreachable", ok: false }] }
  });
  const flow = createAppUpdateFlow({ update, appUpdate });
  await flow.open();
  const view = flowView(flow.state);
  assert.equal(view.statusKey, "update_tizen_check_service_unreachable");
  assert.deepEqual(labels(view), ["retry", "later"]);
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

async function handedOff({ installError = null, visible = true, result = null, onVisible } = {}) {
  const clock = manualScheduler();
  const appUpdate = fakeAppUpdate({ statuses: [{ state: "staged" }], installError, result });
  const failedHandOffs = [];
  const flow = createAppUpdateFlow({
    update,
    appUpdate,
    schedule: clock.schedule,
    unschedule: clock.unschedule,
    isVisible: () => visible,
    onVisible,
    onHandOffFailed: () => failedHandOffs.push(true)
  });
  await flow.open();
  await flow.update();
  await clock.runNext();
  await flow.install({});
  return { flow, clock, appUpdate, failedHandOffs };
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
    installError: Object.assign(new Error("lost"), { code: "LOST", answered: false }),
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

test("the Updater's reason for a failed install is shown when Nuvio comes back", async () => {
  const { flow, clock, failedHandOffs } = await handedOff({
    result: { tag: "1.6.0", ok: false, code: "INSTALL_REFUSED_AUTHOR" }
  });
  await clock.runNext();
  assert.equal(flowView(flow.state).statusKey, "update_tizen_check_identity_mismatch");
  assert.equal(failedHandOffs.length, 1, "the next start has no outcome to wait for");
});

test("a handoff checked while Nuvio is hidden waits until it is visible again", async () => {
  let visibleAgain = null;
  const { flow, clock } = await handedOff({
    visible: false,
    onVisible: (callback) => (visibleAgain = callback)
  });
  await clock.runNext();
  assert.equal(flow.state.phase, FLOW_PHASES.INSTALLING);
  await visibleAgain();
  assert.equal(flowView(flow.state).statusKey, "update_tizen_error_updater_not_opened");
});

test("a LOST the service answered at install is a failure, not a handoff", async () => {
  const { flow, failedHandOffs } = await handedOff({
    installError: Object.assign(new Error("lost"), { code: "LOST", answered: true })
  });
  assert.equal(flow.state.phase, FLOW_PHASES.ERROR);
  assert.equal(flowView(flow.state).statusKey, "update_tizen_error_lost");
  assert.equal(failedHandOffs.length, 1);
});

test("the job's own mode decides about the carry, not the earlier check", async () => {
  const appUpdate = fakeAppUpdate({
    readiness: { ready: true, mode: "update", checks: [] },
    job: { jobId: "job-1", state: "staged", mode: "replace" },
    statuses: [{ state: "staged", mode: "replace" }]
  });
  const flow = createAppUpdateFlow({ update, appUpdate, snapshot: () => "SNAPSHOT" });
  await flow.open();
  await flow.update();
  await tick();
  assert.equal(flow.state.mode, "replace");
  await flow.install({});
  assert.ok(appUpdate.calls.some((call) => call[0] === "putCarry"));
});

test("a staged reinstall the service wants confirmed asks first", async () => {
  const appUpdate = fakeAppUpdate({
    startError: Object.assign(new Error("x"), { code: "REPLACE_NOT_CONFIRMED" })
  });
  const flow = createAppUpdateFlow({ update, appUpdate });
  await flow.open();
  await flow.update();
  await tick();
  assert.equal(flow.state.phase, FLOW_PHASES.CONFIRM_REPLACE);
  assert.equal(flow.state.mode, "replace");
});

test("a few unanswered polls are allowed before the job counts as lost", async () => {
  const scheduler = manualScheduler();
  const missed = { state: "lost", errorKey: "update_tizen_error_lost", answered: false };
  const appUpdate = fakeAppUpdate({
    statuses: [missed, missed, { state: "running", step: "sign" }, missed, missed, missed]
  });
  const flow = createAppUpdateFlow({ update, appUpdate, ...scheduler });
  await flow.open();
  await flow.update();
  await tick();
  for (let i = 0; i < 2; i += 1) await scheduler.runNext();
  assert.equal(flow.state.phase, FLOW_PHASES.WORKING);
  assert.equal(flow.state.step, "sign");
  for (let i = 0; i < 3; i += 1) await scheduler.runNext();
  assert.equal(flow.state.phase, FLOW_PHASES.ERROR);
});

test("a job that fails as not ready goes back to the checks", async () => {
  const appUpdate = fakeAppUpdate({ statuses: [{ state: "failed", errorCode: "NOT_READY" }] });
  const flow = createAppUpdateFlow({ update, appUpdate });
  await flow.open();
  await flow.update();
  await tick();
  assert.equal(flow.state.phase, FLOW_PHASES.READY);
});

test("a failure reported at startup opens on its reason", async () => {
  const appUpdate = fakeAppUpdate();
  const flow = createAppUpdateFlow({ update, appUpdate });
  await flow.open({ errorCode: "INSTALL_REFUSED_PLATFORM" });
  assert.equal(flow.state.phase, FLOW_PHASES.ERROR);
  assert.equal(flowView(flow.state).statusKey, "update_tizen_error_install");
  assert.deepEqual(appUpdate.calls, []);
  await flow.retry();
  assert.equal(flow.state.phase, FLOW_PHASES.READY);
});

test("Update after Cancel, while the first start is unanswered, keeps the job", async () => {
  const scheduler = manualScheduler();
  const appUpdate = fakeAppUpdate({
    statuses: [{ state: "running", step: "download", progress: 0.1 }]
  });
  const answers = [];
  appUpdate.start = (tag, options) => {
    appUpdate.calls.push(["start", tag, options]);
    return new Promise((resolve) =>
      answers.push(() => resolve({ jobId: "job-1", state: "running" }))
    );
  };
  const flow = createAppUpdateFlow({ update, appUpdate, ...scheduler });
  await flow.open();
  const first = flow.update();
  await flow.cancel();
  const second = flow.update();
  answers[0]();
  await first;
  answers[1]();
  await second;
  await tick();
  assert.equal(
    appUpdate.calls.some((call) => call[0] === "cancel" && call[1] === "job-1"),
    false
  );
  assert.equal(flow.state.jobId, "job-1");
  assert.equal(flow.state.phase, FLOW_PHASES.WORKING);
});
