// Details and a focused Continue Watching card start the P2P service ahead of
// a P2P play (owner decision D17): once per app session, and never where the
// service is not packaged, P2P is off, or the app is not on a Tizen TV.
import assert from "node:assert/strict";
import test from "node:test";

let p2pEnabled = true;
globalThis.localStorage = {
  getItem: (key) =>
    key === "torrentSettings" ? JSON.stringify({ p2pEnabled, torrentProfile: "FAST" }) : null,
  setItem() {},
  removeItem() {}
};
globalThis.__NUVIO_PLATFORM__ = "tizen";
globalThis.tizen = {
  systeminfo: {
    getCapability(name) {
      if (name.includes("platform.version")) return "9.0";
      return false;
    }
  },
  application: { getCurrentApplication: () => ({ appInfo: { packageId: "NuvioTV001" } }) }
};

const { TizenStreamingServerResolver } =
  await import("../js/core/p2p/tizenStreamingServerResolver.js");
const { TizenEngineFsService } = await import("../js/platform/tizen/tizenEngineFsService.js");
const { TizenCapabilities } = await import("../js/platform/tizen/tizenCapabilities.js");
const starts = [];
TizenEngineFsService.ensureStarted = async (options) => {
  starts.push(options);
  return { status: "success" };
};

test("a disabled P2P setting starts nothing", () => {
  p2pEnabled = false;
  assert.equal(TizenStreamingServerResolver.warmUpService(), false);
  assert.deepEqual(starts, []);
  p2pEnabled = true;
});

test("the service is started once per session, not on every focus", () => {
  assert.equal(TizenCapabilities.canUseP2p(), true, "this fixture is a P2P-capable TV");
  assert.equal(TizenStreamingServerResolver.warmUpService(), true);
  assert.equal(TizenStreamingServerResolver.warmUpService(), false);
  assert.equal(TizenStreamingServerResolver.warmUpService(), false);
  assert.deepEqual(starts, [{ purpose: "p2p" }]);
});
