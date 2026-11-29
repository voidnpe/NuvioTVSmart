import assert from "node:assert/strict";
import test from "node:test";
import { selectAutoPlayStream } from "./streamAutoPlaySelector.js";

const plugin = {
  id: "p1",
  addonName: "PluginRepo",
  url: "https://example.test/p1",
  behaviorHints: { bingeGroup: "group-a" }
};
const sameGroup = { preferredBingeGroup: "group-a", preferBingeGroupInSelection: true };

test("the remembered binge group is matched before the auto-play source filters", () => {
  const filters = [
    { source: "INSTALLED_ADDONS_ONLY", installedAddonNames: ["Torrentio"] },
    { selectedPlugins: ["Other"] }
  ];
  for (const filter of filters) {
    for (const mode of ["MANUAL", "FIRST_STREAM"]) {
      const options = { mode, ...filter, ...sameGroup };
      assert.equal(selectAutoPlayStream([plugin], options)?.id, "p1", JSON.stringify(options));
      assert.equal(
        selectAutoPlayStream([plugin], { ...options, bingeGroupOnly: true })?.id,
        "p1",
        JSON.stringify(options)
      );
    }
  }
  // Without a group match, the filters still decide.
  assert.equal(
    selectAutoPlayStream([plugin], { mode: "FIRST_STREAM", selectedPlugins: ["Other"] }),
    null
  );
});
