import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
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

test("plugin fetches cannot reach the Plugin Service itself", async () => {
  const { createPluginHttpServer } = require(pluginHttpPath);
  const other = http.createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("other local server");
  });
  const otherPort = await listen(other);
  try {
    await withServer(
      () => createPluginHttpServer({ port: 0, logger: null }),
      async (port) => {
        const self = await post(port, "/fetch", {
          url: `http://127.0.0.1:${port}/health`,
          requestId: "self",
          scraperId: "test"
        });
        assert.notEqual(self.status, 200);
        assert.match(self.body.errorText, /local service/);

        const viaName = await post(port, "/fetch", {
          url: `http://localhost:${port}/health`,
          requestId: "name",
          scraperId: "test"
        });
        assert.match(viaName.body.errorText, /local service/);

        const elsewhere = await post(port, "/fetch", {
          url: `http://127.0.0.1:${otherPort}/`,
          requestId: "other",
          scraperId: "test"
        });
        assert.equal(elsewhere.status, 200);
      }
    );
  } finally {
    other.close();
  }
});
