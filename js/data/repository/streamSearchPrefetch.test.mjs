import assert from "node:assert/strict";
import test from "node:test";
import { StreamSearchSessionCache } from "./streamSearchSessionCache.js";

// Details starts the add-on part of a source search early; the plugin part
// waits until Streams asks for the same search.

const key = { profileId: "1", type: "movie", videoId: "tt1", sourceConfiguration: "a" };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function prefetchedProducer() {
  const calls = { runs: 0, pluginStart: null, emitChunk: null, finish: null };
  const producer = ({ emitChunk, pluginStart }) => {
    calls.runs += 1;
    calls.emitChunk = emitChunk;
    calls.pluginStart = pluginStart;
    return new Promise((resolve) => {
      calls.finish = resolve;
    });
  };
  return { calls, producer };
}

test("Streams takes over a prefetched search with the results already found", async () => {
  const cache = new StreamSearchSessionCache();
  const { calls, producer } = prefetchedProducer();
  const cancel = cache.prefetch(key, producer);
  await tick();
  assert.equal(calls.runs, 1);
  const addonChunk = { status: "success", data: [{ addonName: "A", streams: [{ url: "u" }] }] };
  calls.emitChunk(addonChunk);
  let pluginsStarted = null;
  calls.pluginStart.then((started) => (pluginsStarted = started));
  await tick();
  assert.equal(pluginsStarted, null, "plugins wait for Streams");

  const seen = [];
  const observed = cache.observe(key, {
    producer: () => assert.fail("the prefetched search is reused"),
    onChunk: (chunk) => seen.push(chunk)
  });
  await tick();
  assert.equal(pluginsStarted, true);
  assert.deepEqual(seen, [addonChunk]);
  cancel();
  calls.finish({ status: "success", data: addonChunk.data });
  assert.deepEqual((await observed).data, addonChunk.data, "cancel after the take-over is a no-op");
});

test("a prefetch left unclaimed is dropped with its plugin part never started", async () => {
  const cache = new StreamSearchSessionCache();
  const first = prefetchedProducer();
  const cancel = cache.prefetch(key, first.producer);
  await tick();
  cancel();
  assert.equal(await first.calls.pluginStart, false);

  const second = prefetchedProducer();
  void cache.observe(key, { producer: second.producer });
  await tick();
  assert.equal(second.calls.runs, 1, "Streams starts a full search of its own");
});

test("no prefetch when the search already runs or is kept", async () => {
  const cache = new StreamSearchSessionCache();
  const running = prefetchedProducer();
  void cache.observe(key, { producer: running.producer });
  await tick();
  assert.equal(cache.prefetch(key, prefetchedProducer().producer), null);
});

test("the plugin part gets the options of the screen that claims the search", async () => {
  const cache = new StreamSearchSessionCache();
  const { calls, producer } = prefetchedProducer();
  cache.prefetch(key, producer);
  await tick();
  const controller = new AbortController();
  void cache.observe(key, {
    producer: () => assert.fail("the prefetched search is reused"),
    signal: controller.signal,
    pluginOptions: {
      itemId: "tt1",
      priorityBingeGroup: "plugin|remembered",
      signal: controller.signal,
      onChunk() {}
    }
  });
  // Streams' remembered binge group still orders the plugins; its callbacks
  // and signal stay with Streams.
  assert.deepEqual(await calls.pluginStart, {
    itemId: "tt1",
    priorityBingeGroup: "plugin|remembered"
  });
});

test("Details opened again keeps the search the first visit is releasing", async () => {
  const cache = new StreamSearchSessionCache();
  const first = prefetchedProducer();
  const releaseFirstVisit = cache.prefetch(key, first.producer);
  await tick();
  const releaseSecondVisit = cache.prefetch(key, prefetchedProducer().producer);
  assert.equal(typeof releaseSecondVisit, "function");
  releaseFirstVisit();
  void cache.observe(key, { producer: () => assert.fail("the held search is reused") });
  assert.equal(await first.calls.pluginStart, true);
  releaseSecondVisit();
  assert.equal(first.calls.runs, 1);
});
