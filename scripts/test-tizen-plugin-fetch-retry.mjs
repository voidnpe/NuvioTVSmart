import assert from "node:assert/strict";
import test from "node:test";

// A plugin fetch that meets a stopped Plugin Service is sent once more
// through a restarted one, so that scraper keeps its result.
globalThis.__NUVIO_PLATFORM__ = "tizen";
globalThis.__NUVIO_TIZEN_PLUGIN_SERVICE_ID__ = "DemoPkg.PluginService";
let launches = 0;
globalThis.tizen = {
  systeminfo: {
    getCapability: (name) => (name.includes("platform.version") ? "6.0" : false)
  },
  application: {
    launch: (_id, onSuccess) => {
      launches += 1;
      serviceUp = true;
      onSuccess?.();
    }
  }
};

let serviceUp = true;
let refuseNextFetch = 0;
const fetches = [];
globalThis.fetch = async (url, options = {}) => {
  const { pathname } = new URL(url);
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  if (!serviceUp) throw new TypeError("Failed to fetch");
  if (pathname === "/health") {
    return ok({ returnValue: true, service: "nuvio-plugin-network", protocolVersion: 1 });
  }
  if (pathname === "/fetch") {
    fetches.push(JSON.parse(options.body).requestId);
    if (refuseNextFetch > 0) {
      refuseNextFetch -= 1;
      serviceUp = false;
      throw new TypeError("Failed to fetch");
    }
    return ok({ returnValue: true, status: 200 });
  }
  return ok({ returnValue: true });
};

const { TizenPluginService } = await import("../js/platform/tizen/tizenPluginService.js");

test("a fetch that meets a stopped service is retried through a restarted one", async () => {
  await TizenPluginService.fetch({ requestId: "warm" });
  refuseNextFetch = 1;
  const result = await TizenPluginService.fetch({ requestId: "r1" });
  assert.equal(result.returnValue, true);
  assert.deepEqual(fetches.slice(-2), ["r1", "r1"]);
  assert.equal(launches, 1);
});

test("a fetch is retried only once", async () => {
  refuseNextFetch = 2;
  serviceUp = true;
  const original = globalThis.tizen.application.launch;
  // The restart does not help this time: the service stops again.
  await assert.rejects(TizenPluginService.fetch({ requestId: "r2" }), /Failed to fetch/);
  assert.equal(fetches.filter((id) => id === "r2").length, 2);
  globalThis.tizen.application.launch = original;
});

test("only GET and HEAD fetches are retried", async () => {
  serviceUp = true;
  await TizenPluginService.fetch({ requestId: "warm-post" });
  refuseNextFetch = 1;
  await assert.rejects(
    TizenPluginService.fetch({ requestId: "post", method: "post" }),
    /Failed to fetch/
  );
  assert.equal(fetches.filter((id) => id === "post").length, 1);
  serviceUp = true;
  refuseNextFetch = 1;
  await TizenPluginService.fetch({ requestId: "head", method: "HEAD" });
  assert.equal(fetches.filter((id) => id === "head").length, 2);
});

test("other requests are not retried", async () => {
  serviceUp = true;
  await TizenPluginService.fetch({ requestId: "warm-2" });
  serviceUp = false;
  await assert.rejects(TizenPluginService.request("cache/clear"));
  serviceUp = true;
});
