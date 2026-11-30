// The providers of one plugin search ask the service for the same page at the
// same time. Identical GETs share one upstream request while it runs; every
// caller still gets the full result under its own request id.
"use strict";

const assert = require("assert");
const http = require("http");
const path = require("path");
const test = require("node:test");
const { createPluginHttpServer } = require(path.join(__dirname, "../services/plugin-http.cjs"));

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port))
  );
}

async function setup() {
  const hits = [];
  const upstream = http.createServer((request, response) => {
    hits.push(`${request.method} ${request.url} ${request.headers["x-key"] || ""}`);
    if (request.url === "/never") {
      // Left open until the service gives up on it.
      request.on("close", () => hits.push("closed"));
      return;
    }
    if (request.url === "/fail") {
      response.writeHead(500);
      return setTimeout(() => response.end("busy"), 80);
    }
    setTimeout(() => response.end(`page ${request.url}`), 80);
  });
  const service = createPluginHttpServer({ port: 0, logger: null });
  const base = `http://127.0.0.1:${await listen(upstream)}`;
  const servicePort = await listen(service);
  const post = (route, payload) => {
    const body = JSON.stringify(payload);
    let request;
    const done = new Promise((resolve) => {
      request = http.request(
        {
          host: "127.0.0.1",
          port: servicePort,
          method: "POST",
          path: route,
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
        },
        (response) => {
          let text = "";
          response.on("data", (chunk) => (text += chunk));
          response.on("end", () =>
            resolve({ httpStatus: response.statusCode, ...JSON.parse(text) })
          );
        }
      );
      request.on("error", (error) => resolve({ error: error.message }));
      request.end(body);
    });
    return { done, abort: () => request.destroy() };
  };
  const fetch = (requestId, extra = {}) =>
    post("/fetch", { url: `${base}/page`, requestId, ...extra });
  const close = () => {
    upstream.closeAllConnections();
    upstream.close();
    service.closeAllConnections();
    service.close();
  };
  return { base, hits, post, fetch, close };
}

test("identical GETs in flight share one upstream request", async (t) => {
  const { hits, fetch, close } = await setup();
  t.after(close);
  const results = await Promise.all(["a", "b", "c", "d"].map((id) => fetch(id).done));
  assert.equal(hits.length, 1);
  results.forEach((result, index) => {
    assert.equal(result.httpStatus, 200);
    assert.equal(result.body, "page /page");
    assert.equal(result.requestId, ["a", "b", "c", "d"][index]);
  });
  // A provider asking for the same page later in the search gets the kept answer.
  const later = await fetch("e").done;
  assert.equal(hits.length, 1);
  assert.equal(later.body, "page /page");
  assert.equal(later.requestId, "e");
});

test("different headers, methods or bodies are not shared", async (t) => {
  const { hits, fetch, close } = await setup();
  t.after(close);
  await Promise.all([
    fetch("a").done,
    fetch("b", { headers: { "X-Key": "1" } }).done,
    fetch("c", { method: "POST", body: "q=1" }).done,
    fetch("d", { method: "POST", body: "q=1" }).done
  ]);
  assert.equal(hits.length, 4);
});

test("one caller cancelling does not cancel the others", async (t) => {
  const { hits, post, fetch, close } = await setup();
  t.after(close);
  const first = fetch("a");
  const second = fetch("b");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await post("/cancel", { requestId: "a" }).done;
  const [cancelled, kept] = await Promise.all([first.done, second.done]);
  assert.equal(cancelled.httpStatus, 502);
  assert.equal(kept.httpStatus, 200);
  assert.equal(kept.body, "page /page");
  assert.equal(hits.length, 1);
});

test("the upstream request stops when every caller has gone", async (t) => {
  const { base, hits, post, close } = await setup();
  t.after(close);
  const callers = ["a", "b"].map((requestId) =>
    post("/fetch", { url: `${base}/never`, requestId })
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  await post("/cancel", { requestId: "a" }).done;
  await post("/cancel", { requestId: "b" }).done;
  const results = await Promise.all(callers.map((caller) => caller.done));
  assert.deepEqual(
    results.map((result) => result.httpStatus),
    [502, 502]
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(hits, [`GET /never `, "closed"]);
});

test("failed answers are not kept", async (t) => {
  const { base, hits, post, close } = await setup();
  t.after(close);
  await post("/fetch", { url: `${base}/fail`, requestId: "a" }).done;
  await post("/fetch", { url: `${base}/fail`, requestId: "b" }).done;
  assert.equal(hits.length, 2);
});

test("a failed answer shared by three callers counts once for the host circuit", async (t) => {
  const { base, hits, post, close } = await setup();
  t.after(close);
  const shared = await Promise.all(
    ["a", "b", "c"].map((requestId) => post("/fetch", { url: `${base}/fail`, requestId }).done)
  );
  assert.deepEqual(
    shared.map((result) => result.status),
    [500, 500, 500]
  );
  // Three failures would open the circuit (503 without an upstream request).
  const next = await post("/fetch", { url: `${base}/fail`, requestId: "d" }).done;
  assert.equal(next.httpStatus, 200);
  assert.equal(hits.length, 2);
});
