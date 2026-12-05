import assert from "node:assert/strict";
import test from "node:test";

// A cold P2P service starts listening some time after the start call; the
// wait for its first /settings answer must notice it promptly, since play
// waits for that answer.
globalThis.__NUVIO_PLATFORM__ = "tizen";
globalThis.__NUVIO_TIZEN_ENGINEFS_SERVICE_ENABLED__ = true;
globalThis.__NUVIO_TIZEN_ENGINEFS_SERVICE_ID__ = "DemoPkg.EngineFsService";

const { Platform } = await import("../js/platform/index.js");
const { TizenEngineFsService } = await import("../js/platform/tizen/tizenEngineFsService.js");
const { resetTizenCapabilitiesCache } = await import("../js/platform/tizen/tizenCapabilities.js");

test("a service that starts listening late is found within about 100 ms", async () => {
  let readyAt = Infinity;
  globalThis.tizen = {
    systeminfo: {
      getCapability(name) {
        if (name.includes("platform.version")) return "9.0";
        return name.includes("web.service");
      }
    },
    application: { getCurrentApplication: () => ({ appInfo: { packageId: "DemoPkg" } }) }
  };
  globalThis.__NUVIO_TIZEN_WRT_SERVICE__ = {
    Service: class {
      start() {
        // Listening 470 ms after the start call, which stays pending as on
        // Tizen 9/10 (its grace window is 1.5 s), between two 450 ms rounds.
        readyAt = Date.now() + 470;
        return new Promise(() => {});
      }
    }
  };
  globalThis.fetch = async () => {
    if (Date.now() < readyAt) throw new TypeError("Failed to fetch");
    return { ok: true, json: async () => ({}) };
  };
  Platform.current = null;
  resetTizenCapabilitiesCache();

  const result = await TizenEngineFsService.ensureStarted({ purpose: "p2p" });
  const lateMs = Date.now() - readyAt;
  assert.equal(result.status, "success");
  assert.ok(lateMs < 200, `found ${lateMs} ms after the service listened`);
});
