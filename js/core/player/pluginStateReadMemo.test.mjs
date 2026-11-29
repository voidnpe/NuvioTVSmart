import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("./pluginManager.js", import.meta.url), "utf8");
const slice = (from, to) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `missing ${from}`);
  return source.slice(start, end);
};

function manager() {
  let reads = 0;
  const revisions = new Map();
  const stored = { settings: { pluginsEnabled: true, groupStreamsByRepository: true } };
  let activeProfile = "1";
  const context = vm.createContext({
    PluginStore: {
      get: () => {
        reads += 1;
        return JSON.parse(JSON.stringify(stored));
      }
    },
    normalizePluginState: (state) => state,
    ProfileManager: { getActiveProfileId: () => activeProfile },
    LocalStore: { revision: (key) => revisions.get(key) || 0 }
  });
  vm.runInContext(
    `${slice("function currentState(", "function diagnosticError(")}
     globalThis.manager = { ${slice("get pluginsEnabled() {", "getEffectiveProfileId() {")} };`,
    context
  );
  return {
    manager: context.manager,
    reads: () => reads,
    write: (key = "pluginState") => revisions.set(key, (revisions.get(key) || 0) + 1),
    stored,
    useProfile: (id) => (activeProfile = id)
  };
}

test("the plugin switches are read from one copy until the plugin state is written", () => {
  const plugins = manager();
  for (let index = 0; index < 20; index++) {
    assert.equal(plugins.manager.groupStreamsByRepository, true);
    assert.equal(plugins.manager.pluginsEnabled, true);
  }
  assert.equal(plugins.reads(), 1);

  plugins.stored.settings.groupStreamsByRepository = false;
  plugins.write();
  assert.equal(plugins.manager.groupStreamsByRepository, false, "a write is seen at once");
  assert.equal(plugins.reads(), 2);

  plugins.write("profiles");
  plugins.manager.pluginsEnabled;
  plugins.useProfile("2");
  plugins.manager.pluginsEnabled;
  assert.equal(plugins.reads(), 4, "a profile change or a new profile list reads again");
});
