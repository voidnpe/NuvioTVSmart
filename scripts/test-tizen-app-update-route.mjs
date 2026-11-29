import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginHttpPath = path.join(rootDir, "services", "plugin-http.cjs");

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port))
  );
}

function post(port, route, body, headers = {}) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: route,
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers }
      },
      (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: JSON.parse(text)
          })
        );
      }
    );
    request.on("error", reject);
    request.end(data);
  });
}

async function withServer(createServer, run) {
  const server = createServer();
  const port = await listen(server);
  try {
    return await run(port);
  } finally {
    server.close();
  }
}

test("routes actions to the app update handler", async () => {
  const { createPluginHttpServer } = require(pluginHttpPath);
  await withServer(
    () => createPluginHttpServer({ port: 0, logger: null }),
    async (port) => {
      const { status, body, headers } = await post(port, "/app-update", { action: "status" });
      assert.equal(status, 200);
      assert.equal(body.state, "lost");
      assert.equal(headers["access-control-allow-origin"], "*");
    }
  );
});

test("503 when the app update module is not packaged", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-route-"));
  try {
    for (const name of ["plugin-http.cjs", "custom-poster-config.cjs", "plugin-ca.pem"]) {
      cpSync(path.join(rootDir, "services", name), path.join(dir, name));
    }
    const { createPluginHttpServer } = require(path.join(dir, "plugin-http.cjs"));
    await withServer(
      () => createPluginHttpServer({ port: 0, logger: null }),
      async (port) => {
        const { status, body } = await post(port, "/app-update", { action: "status" });
        assert.equal(status, 503);
        assert.equal(body.errorText, "App update is not packaged");
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects http(s) origins and bodies that are not JSON", async () => {
  const { createPluginHttpServer } = require(pluginHttpPath);
  await withServer(
    () => createPluginHttpServer({ port: 0, logger: null }),
    async (port) => {
      const evil = await post(
        port,
        "/app-update",
        { action: "status" },
        { Origin: "https://evil.example" }
      );
      assert.equal(evil.status, 403);
      const local = await post(
        port,
        "/app-update",
        { action: "status" },
        { Origin: "http://localhost:8080" }
      );
      assert.equal(local.status, 403);
      const text = await post(port, "/app-update", '{"action":"status"}', {
        "Content-Type": "text/plain"
      });
      assert.equal(text.status, 415);
      const file = await post(port, "/app-update", { action: "status" }, { Origin: "file://" });
      assert.equal(file.status, 200);
      const opaque = await post(port, "/app-update", { action: "status" }, { Origin: "null" });
      assert.equal(opaque.status, 200);
    }
  );
});

test("plugins cannot drive the self-update through the fetch proxy", async () => {
  const { createPluginHttpServer } = require(pluginHttpPath);
  await withServer(
    () => createPluginHttpServer({ port: 0, logger: null }),
    async (port) => {
      for (const host of ["127.0.0.1", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::ffff:0:0]"]) {
        const proxied = await post(port, "/fetch", {
          url: `http://${host}:${port}/app-update`,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "carry-take" }),
          requestId: `app-update-${host}`,
          scraperId: "test"
        });
        assert.notEqual(proxied.status, 200, host);
        assert.match(proxied.body.errorText, /local service/, host);
      }
      const marked = await post(
        port,
        "/app-update",
        { action: "status" },
        { "X-Nuvio-Plugin-Fetch": "1" }
      );
      assert.equal(marked.status, 403);
    }
  );
});
