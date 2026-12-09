import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginHttpPath = path.join(rootDir, "services", "plugin-http.cjs");
const privateDataPath = path.join(rootDir, "services", "tizen", "app-update", "private-data.cjs");
// The Plugin Service's per-start secret (tizen/plugin-service.js).
const TOKEN = "0123456789abcdef0123456789abcdef";
const withToken = { "X-Nuvio-Service-Token": TOKEN };
const appUpdateToken = () => TOKEN;

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port))
  );
}

function post(port, route, body, headers = withToken) {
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
    () => createPluginHttpServer({ port: 0, logger: null, appUpdateToken }),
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
      () => createPluginHttpServer({ port: 0, logger: null, appUpdateToken }),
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
    () => createPluginHttpServer({ port: 0, logger: null, appUpdateToken }),
    async (port) => {
      const evil = await post(
        port,
        "/app-update",
        { action: "status" },
        { ...withToken, Origin: "https://evil.example" }
      );
      assert.equal(evil.status, 403);
      const local = await post(
        port,
        "/app-update",
        { action: "status" },
        { ...withToken, Origin: "http://localhost:8080" }
      );
      assert.equal(local.status, 403);
      const text = await post(port, "/app-update", '{"action":"status"}', {
        ...withToken,
        "Content-Type": "text/plain"
      });
      assert.equal(text.status, 415);
      const file = await post(
        port,
        "/app-update",
        { action: "status" },
        {
          ...withToken,
          Origin: "file://"
        }
      );
      assert.equal(file.status, 200);
      const opaque = await post(
        port,
        "/app-update",
        { action: "status" },
        {
          ...withToken,
          Origin: "null"
        }
      );
      assert.equal(opaque.status, 200);
    }
  );
});

test("plugins cannot drive the self-update through the fetch proxy", async () => {
  const { createPluginHttpServer } = require(pluginHttpPath);
  await withServer(
    () => createPluginHttpServer({ port: 0, logger: null, appUpdateToken }),
    async (port) => {
      for (const host of ["127.0.0.1", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::ffff:0:0]"]) {
        const proxied = await post(port, "/fetch", {
          url: `http://${host}:${port}/app-update`,
          method: "POST",
          headers: { "Content-Type": "application/json", ...withToken },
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
        { ...withToken, "X-Nuvio-Plugin-Fetch": "1" }
      );
      assert.equal(marked.status, 403);
    }
  );
});

test("only callers with the service's secret reach the app update", async () => {
  const { createPluginHttpServer } = require(pluginHttpPath);
  await withServer(
    () => createPluginHttpServer({ port: 0, logger: null, appUpdateToken }),
    async (port) => {
      // Sandboxed frames send Origin null, other packaged apps file://.
      for (const headers of [
        {},
        { Origin: "null" },
        { Origin: "file://" },
        { "X-Nuvio-Service-Token": "" },
        { "X-Nuvio-Service-Token": TOKEN.slice(0, -1) },
        { "X-Nuvio-Service-Token": `${TOKEN}0` },
        { "X-Nuvio-Service-Token": TOKEN.toUpperCase() }
      ]) {
        const refused = await post(port, "/app-update", { action: "identity-status" }, headers);
        assert.equal(refused.status, 401, JSON.stringify(headers));
        assert.equal(refused.body.errorCode, "TOKEN_REJECTED");
        assert.equal(refused.body.phoneUrl, undefined);
      }
      const allowed = await post(port, "/app-update", { action: "status" });
      assert.equal(allowed.status, 200);
    }
  );
  // The preflight lets the page send the header.
  await withServer(
    () => createPluginHttpServer({ port: 0, logger: null, appUpdateToken }),
    (port) =>
      new Promise((resolve, reject) => {
        http
          .request(
            { host: "127.0.0.1", port, path: "/app-update", method: "OPTIONS" },
            (response) => {
              assert.equal(response.statusCode, 204);
              assert.match(
                response.headers["access-control-allow-headers"],
                /\bX-Nuvio-Service-Token\b/
              );
              response.resume();
              response.on("end", resolve);
            }
          )
          .on("error", reject)
          .end();
      })
  );
  // Without a secret (Store builds, or a TV where it could not be written)
  // nothing gets through, not even an empty header.
  for (const token of [undefined, () => null, () => ""]) {
    await withServer(
      () => createPluginHttpServer({ port: 0, logger: null, appUpdateToken: token }),
      async (port) => {
        assert.equal((await post(port, "/app-update", { action: "status" })).status, 401);
        const empty = { "X-Nuvio-Service-Token": "" };
        assert.equal((await post(port, "/app-update", { action: "status" }, empty)).status, 401);
      }
    );
  }
});

function withPackage(run) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-private-"));
  const packageDir = path.join(dir, "wgt");
  mkdirSync(packageDir);
  writeFileSync(
    path.join(packageDir, "config.xml"),
    '<widget><tizen:application id="NuvioTV001.NuvioTV" package="NuvioTV001"/></widget>'
  );
  const roots = [path.join(dir, "home"), path.join(dir, "opt")];
  return Promise.resolve(run({ dir, packageDir, roots })).finally(() =>
    rmSync(dir, { recursive: true, force: true })
  );
}

test("the secret is new at each start and private to Nuvio's data folder", () =>
  withPackage(({ packageDir, roots }) => {
    const { createServiceToken, findDataDir } = require(privateDataPath);
    assert.equal(findDataDir({ packageDir, roots }), null);
    assert.throws(() => createServiceToken({ packageDir, roots }), { code: "NO_PRIVATE_DATA" });

    // Older TVs only have the /opt/usr path.
    const dataDir = path.join(roots[1], "NuvioTV001", "data");
    mkdirSync(dataDir, { recursive: true });
    assert.equal(findDataDir({ packageDir, roots }), dataDir);
    const first = createServiceToken({ packageDir, roots });
    assert.match(first, /^[0-9a-f]{32}$/);
    const file = path.join(dataDir, "app-update-token");
    assert.equal(readFileSync(file, "utf8"), first);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const second = createServiceToken({ packageDir, roots });
    assert.notEqual(second, first);
    assert.equal(readFileSync(file, "utf8"), second);

    // Tizen 7 and later: /home/owner comes first.
    const newer = path.join(roots[0], "NuvioTV001", "data");
    mkdirSync(newer, { recursive: true });
    assert.equal(findDataDir({ packageDir, roots }), newer);
    assert.equal(findDataDir({ packageDir: path.join(packageDir, "missing"), roots }), null);
  }));
