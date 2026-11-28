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

function get(port, route, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: route, headers }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
    });
    request.on("error", reject);
    request.end();
  });
}

test("plugin fetches cannot reach the Plugin Service itself", async () => {
  const { createPluginHttpServer } = require(pluginHttpPath);
  const other = http.createServer((request, response) => {
    if (request.url.startsWith("/redirect?")) {
      response.writeHead(302, { Location: decodeURIComponent(request.url.slice(10)) });
      response.end();
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(request.headers));
  });
  const otherPort = await listen(other);
  try {
    await withServer(
      () => createPluginHttpServer({ port: 0, logger: null }),
      async (port) => {
        let id = 0;
        const fetchVia = (url, headers) =>
          post(port, "/fetch", { url, headers, requestId: `r${(id += 1)}`, scraperId: "test" });

        // Every notation of loopback and of the unspecified address, IPv4 and
        // IPv6, including the IPv4-mapped forms that Node and Linux accept.
        const hosts = [
          "127.0.0.1",
          "127.1",
          "2130706433",
          "localhost",
          "0.0.0.0",
          "[::]",
          "[::1]",
          "[0:0:0:0:0:0:0:1]",
          "[::ffff:127.0.0.1]",
          "[::ffff:7f00:1]",
          "[0:0:0:0:0:ffff:7f00:1]",
          "[::ffff:0.0.0.0]",
          "[::ffff:0:0]",
          "[::127.0.0.1]"
        ];
        for (const host of hosts) {
          const self = await fetchVia(`http://${host}:${port}/health`);
          assert.notEqual(self.status, 200, host);
          assert.match(self.body.errorText, /local service/, host);
        }

        // A redirect hop is checked like the first request.
        for (const target of [
          "http://localhost:PORT/health",
          "http://[::ffff:127.0.0.1]:PORT/health"
        ]) {
          const location = encodeURIComponent(target.replace("PORT", port));
          const redirected = await fetchVia(`http://127.0.0.1:${otherPort}/redirect?${location}`);
          assert.match(redirected.body.errorText, /local service/, target);
        }

        // Nuvio's other local services (streaming server, Updater, subtitle
        // service) are refused as well, before any connection is made.
        for (const servicePort of [2710, 2713, 2715]) {
          const service = await fetchVia(`http://[::ffff:7f00:1]:${servicePort}/`);
          assert.match(service.body.errorText, /local service/, String(servicePort));
        }

        // The refusals above do not open the 127.0.0.1 circuit, and other
        // local servers stay reachable. Each fetch carries the marker header,
        // which the plugin cannot replace.
        const elsewhere = await fetchVia(`http://127.0.0.1:${otherPort}/`, {
          "x-nuvio-plugin-fetch": "0"
        });
        assert.equal(elsewhere.status, 200);
        assert.equal(JSON.parse(elsewhere.body.body)["x-nuvio-plugin-fetch"], "1");
      }
    );
  } finally {
    other.close();
  }
});

test("the Plugin Service refuses any request that carries the plugin fetch marker", async () => {
  const { createPluginHttpServer, PLUGIN_FETCH_HEADER } = require(pluginHttpPath);
  assert.equal(PLUGIN_FETCH_HEADER, "X-Nuvio-Plugin-Fetch");
  await withServer(
    () => createPluginHttpServer({ port: 0, logger: null }),
    async (port) => {
      assert.equal((await get(port, "/health")).status, 200);
      const marked = await get(port, "/health", { [PLUGIN_FETCH_HEADER]: "1" });
      assert.equal(marked.status, 403);
      assert.match(marked.body.errorText, /local service/);
      const markedPost = await post(
        port,
        "/fetch",
        { url: "http://192.0.2.1/" },
        { [PLUGIN_FETCH_HEADER]: "" }
      );
      assert.equal(markedPost.status, 403);
    }
  );
});

test("only fetches to addresses that are not public carry the plugin fetch marker", () => {
  const { isNonPublicAddress } = require(pluginHttpPath);
  for (const address of [
    "127.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.10",
    "169.254.1.1",
    "100.64.0.1",
    "::1",
    "::",
    "::ffff:7f00:1",
    "::ffff:192.168.0.10",
    "fd12:3456::1",
    "fe80::1%eth0"
  ]) {
    assert.equal(isNonPublicAddress(address), true, address);
  }
  for (const address of ["192.0.2.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1"]) {
    assert.equal(isNonPublicAddress(address), false, address);
  }
});
