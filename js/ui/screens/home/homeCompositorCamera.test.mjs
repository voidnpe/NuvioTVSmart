import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

// On TV the Home rows move by a compositor animation of their transform: one
// scrollTop write to the target, keyframes sampled from the closed form of
// the same critically damped spring the JS loop integrates, no per-frame work.

const strip = (source) => source.replace(/^import [\s\S]*?;$/gm, "").replace(/^export /gm, "");
const source02 = strip(
  await readFile(
    new URL("./homeScreenMethods-02-restore-modern-focus-state.js", import.meta.url),
    "utf8"
  )
);

// Each animation's ready promise; a test can make it reject (a move cancelled
// before the compositor started it).
let harnessReady = () => Promise.resolve();

function harness({ camera = null, tizen = true, maxScrollTop = Infinity } = {}) {
  let now = 1000;
  const rafs = new Map();
  let nextRaf = 1;
  const animations = [];
  const storage = new Map(camera ? [["nuvio.debug.camera", camera]] : []);
  const context = vm.createContext({
    internals: {
      MODERN_HOME_CONSTANTS: { springScrollStiffness: 180, springScrollDampingRatio: 0.95 },
      findHomeFocusIdentityMatch: () => null,
      MODERN_CAMERA_PAN_EASING: (t) => t
    },
    isModernTvProfile: () => true,
    getTvRuntimePerformanceProfile: () => ({ isTvRuntime: true }),
    performance: { now: () => now },
    document: {
      timeline: {
        get currentTime() {
          return now;
        }
      },
      documentElement: { classList: { contains: (name) => tizen && name === "tizen-tv" } }
    },
    localStorage: { getItem: (key) => storage.get(key) ?? null },
    getComputedStyle: (element) => ({ transform: element.currentTransform() }),
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (callback) => {
      rafs.set(nextRaf, callback);
      return nextRaf++;
    },
    cancelAnimationFrame: (id) => rafs.delete(id),
    WeakMap,
    Set,
    Math,
    Number,
    String,
    Promise
  });
  context.globalThis = context;
  vm.runInContext(`${source02}\nglobalThis.api = createHomeScreenMethods02();`, context);
  const screen = Object.assign(Object.create(context.api), {
    shouldUseImmediateFocusScroll: () => false
  });

  const writes = [];
  let scrollTop = 0;
  const content = {
    animate(keyframes, options) {
      const animation = {
        keyframes,
        options,
        startTime: null,
        cancelled: false,
        ready: harnessReady(),
        cancel() {
          this.cancelled = true;
        }
      };
      animations.push(animation);
      return animation;
    },
    // The transform the running animation shows now (linear between keyframes).
    currentTransform() {
      const animation = animations.at(-1);
      if (!animation || animation.cancelled) return "none";
      const start = animation.startTime ?? now;
      const progress = Math.min(1, (now - start) / animation.options.duration);
      const frames = animation.keyframes;
      const value = (frame) => Number(frame.transform.match(/-?[\d.]+/)[0]);
      let index = frames.findIndex((frame) => frame.offset >= progress);
      if (index <= 0) return `matrix(1, 0, 0, 1, 0, ${value(frames[0])})`;
      const [a, b] = [frames[index - 1], frames[index]];
      const y = value(a) + ((value(b) - value(a)) * (progress - a.offset)) / (b.offset - a.offset);
      return `matrix(1, 0, 0, 1, 0, ${y})`;
    }
  };
  const container = {
    isConnected: true,
    scrollHeight: 6000,
    clientHeight: 560,
    classList: {
      names: new Set(["home-modern-rows-viewport"]),
      add(name) {
        this.names.add(name);
      },
      remove(name) {
        this.names.delete(name);
      },
      contains(name) {
        return this.names.has(name);
      }
    },
    querySelector: (selector) => (selector === ".home-modern-rows-scroll" ? content : null),
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(value) {
      writes.push(value);
      // The browser clamps a write to the real end of the content.
      scrollTop = Math.min(value, maxScrollTop);
    }
  };
  return { screen, container, animations, writes, rafs, advance: (ms) => (now += ms) };
}

// The JS spring the camera replaces, at 60 frames/s: 5 Euler sub-steps a frame.
function jsSpring(from, to, frames) {
  let position = from;
  let velocity = 0;
  const out = [];
  for (let frame = 0; frame < frames; frame += 1) {
    for (let step = 0; step < 5; step += 1) {
      const acceleration = -1100 * (position - to) - 2 * Math.sqrt(1100) * velocity;
      velocity += acceleration * (1 / 60 / 5);
      position += velocity * (1 / 60 / 5);
    }
    out.push(position);
  }
  return out;
}

const shown = (animation, frame) =>
  -Number(animation.keyframes[frame].transform.match(/-?[\d.]+/)[0]);

test("a TV move writes scrollTop once and animates the rows on the spring's curve", () => {
  const { screen, container, animations, writes, rafs } = harness();
  screen.animateSpringScroll(container, "y", 454);
  assert.deepEqual(writes, [454], "one write, to the target");
  assert.equal(rafs.size, 0, "no frame loop");
  assert.equal(animations.length, 1);
  const [animation] = animations;
  assert.equal(animation.options.easing, "linear");
  assert.equal(animation.keyframes.at(-1).transform, "translateY(0px)");
  const js = jsSpring(0, 454, animation.keyframes.length);
  for (let frame = 1; frame < animation.keyframes.length - 1; frame += 1) {
    const onScreen = 454 + shown(animation, frame);
    assert.ok(
      Math.abs(onScreen - js[frame - 1]) <= 6,
      `frame ${frame}: ${onScreen} vs ${js[frame - 1]}`
    );
  }
  assert.ok(
    animation.options.duration <= 300,
    `settles like the JS spring: ${animation.options.duration} ms`
  );
  assert.equal(container.classList.contains("is-camera-scrolling"), true);
  assert.equal(screen.isScrollAnimationActive?.(container, "y") ?? true, true);
});

test("a new target mid-move goes on from where the rows are, on the same timeline", () => {
  const { screen, container, animations, writes, advance } = harness();
  screen.animateSpringScroll(container, "y", 454);
  animations[0].startTime = 1000;
  advance(50);
  const before =
    container.scrollTop -
    Number(
      container
        .querySelector(".home-modern-rows-scroll")
        .currentTransform()
        .split(",")[5]
        .replace(")", "")
    );
  screen.animateSpringScroll(container, "y", 908);
  assert.deepEqual(writes, [454, 908]);
  assert.equal(animations[0].cancelled, true);
  const next = animations[1];
  assert.equal(next.startTime, 1050, "starts at the current frame time");
  assert.ok(Math.abs(908 + shown(next, 0) - before) <= 3, `continues at ${before}`);
  assert.ok(shown(next, 1) - shown(next, 0) > 0, "still moving the same way");
  assert.ok(
    Math.abs(screen.getVisualScrollTop(container) - before) <= 3,
    "geometry sees the rows where they are"
  );
});

test("cancelling a move leaves the rows where they are, as the JS spring did", () => {
  const { screen, container, animations, writes, advance } = harness();
  screen.animateSpringScroll(container, "y", 454);
  animations[0].startTime = 1000;
  advance(60);
  screen.cancelScrollAnimation(container, "y");
  assert.equal(animations[0].cancelled, true);
  const stoppedAt = writes.at(-1);
  assert.ok(stoppedAt > 100 && stoppedAt < 454, `stopped mid-way at ${stoppedAt}`);
  assert.equal(container.classList.contains("is-camera-scrolling"), false);
});

test("nuvio.debug.camera=off keeps the per-frame JS spring", () => {
  const { screen, container, animations, rafs } = harness({ camera: "off" });
  screen.animateSpringScroll(container, "y", 454);
  assert.equal(animations.length, 0);
  assert.equal(rafs.size, 1);
});

test("a TV track moves its card strip by transform, with one scrollLeft write", async () => {
  const { screen, container, animations, rafs } = harness();
  const strip = container.querySelector(".home-modern-rows-scroll");
  let scrollLeft = 0;
  const leftWrites = [];
  const track = {
    isConnected: true,
    scrollWidth: 5697,
    clientWidth: 1884,
    classList: {
      names: new Set(["home-track"]),
      add(name) {
        this.names.add(name);
      },
      remove(name) {
        this.names.delete(name);
      },
      contains(name) {
        return this.names.has(name);
      }
    },
    querySelector: (selector) => (selector === ":scope > .home-track-strip" ? strip : null),
    get scrollLeft() {
      return scrollLeft;
    },
    set scrollLeft(value) {
      leftWrites.push(value);
      scrollLeft = value;
    }
  };
  screen.animateSpringScroll(track, "x", 253);
  assert.deepEqual(leftWrites, [253]);
  assert.equal(rafs.size, 0);
  assert.equal(animations.length, 1);
  assert.equal(animations[0].keyframes[0].transform, "translateX(253px)");
  assert.equal(animations[0].keyframes.at(-1).transform, "translateX(0px)");
  screen.cancelScrollAnimation(track, "x");
  assert.equal(animations[0].cancelled, true);
  assert.equal(leftWrites.at(-1), 0, "stopped where the cards were");
});

test("the card strip is rendered only where the camera can use it", async () => {
  const { isHomeTrackStripEnabled, wrapHomeTrackCards, getHomeTrackCardParent } =
    await import("./homeTrackStrip.js");
  const root = (...names) => ({ classList: { contains: (name) => names.includes(name) } });
  assert.equal(isHomeTrackStripEnabled(root("tizen-tv")), true);
  assert.equal(
    isHomeTrackStripEnabled(root("tizen-tv", "no-flex-gap")),
    false,
    "gap fallbacks need direct children"
  );
  assert.equal(isHomeTrackStripEnabled(root("legacy-webos")), false);
  globalThis.document = { documentElement: root("tizen-tv") };
  try {
    assert.equal(wrapHomeTrackCards("<a></a>"), '<div class="home-track-strip"><a></a></div>');
  } finally {
    delete globalThis.document;
  }
  assert.equal(wrapHomeTrackCards("<a></a>"), "<a></a>");
  const strip = {};
  assert.equal(getHomeTrackCardParent({ querySelector: () => strip }), strip);
  const track = { querySelector: () => null };
  assert.equal(getHomeTrackCardParent(track), track);
});

test("other TVs keep the per-frame JS spring (the camera's layers are Tizen rules)", () => {
  const { screen, container, animations, rafs } = harness({ tizen: false });
  screen.animateSpringScroll(container, "y", 454);
  assert.equal(animations.length, 0);
  assert.equal(rafs.size, 1);
});

test("a target past the real end starts the move from where the scroller landed", () => {
  // A move down inflates scrollHeight by its transform: the clamp lets 900
  // through, the scroller takes 700.
  const { screen, container, animations, writes } = harness({ maxScrollTop: 700 });
  screen.animateSpringScroll(container, "y", 900);
  assert.equal(writes.at(-1), 900);
  assert.equal(container.scrollTop, 700);
  assert.equal(
    animations[0].keyframes[0].transform,
    "translateY(700px)",
    "the first frame shows the rows where they were (0), no jump"
  );
  assert.equal(screen.getVisualScrollTop(container), 0);
});

test("a move cancelled before the compositor started it does not reject unhandled", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  harnessReady = () => Promise.reject(new Error("AbortError"));
  try {
    const { screen, container } = harness();
    screen.animateSpringScroll(container, "y", 454);
    screen.cancelScrollAnimation(container, "y");
    await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    harnessReady = () => Promise.resolve();
    process.off("unhandledRejection", onUnhandled);
  }
  assert.deepEqual(unhandled, []);
});

test("a card in the strip is placed in its track's content coordinates", async () => {
  const { getTrackCardOffsetLeft } = await import("./homeTrackStrip.js");
  const track = {};
  // The strip (a layer) is the cards' offsetParent; it sits at the track's padding.
  const strip = {
    parentNode: track,
    offsetLeft: 100,
    classList: { contains: (name) => name === "home-track-strip" }
  };
  assert.equal(getTrackCardOffsetLeft({ offsetParent: strip, offsetLeft: 224 }, track), 324);
  assert.equal(getTrackCardOffsetLeft({ offsetParent: track, offsetLeft: 324 }, track), 324);
  assert.equal(getTrackCardOffsetLeft({ offsetParent: {}, offsetLeft: 5 }, track), null);
  assert.equal(getTrackCardOffsetLeft({ offsetParent: null }, track), null);
});

test("folder detail appends its loaded cards into the strip", async () => {
  const source = await readFile(
    new URL(
      "../collection/folderDetailScreenMethods-04-load-more-follow-layout-row.js",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(source, /getHomeTrackCardParent\(track\)\.appendChild\(fragment\)/);
  assert.doesNotMatch(source, /[^.(]track\.appendChild\(/);
});

test("the trailing-edge reveal adds its on-screen overshoot to where the cards are drawn", async () => {
  const source = await readFile(
    new URL("./homeScreenMethods-13-mount-trailer-layer.js", import.meta.url),
    "utf8"
  );
  const reveal = source.slice(source.indexOf("revealExpandedPosterTrailingEdge(node) {"));
  assert.match(
    reveal.slice(0, 1600),
    /getVisualScroll\(track, "x"\)[\s\S]*shownLeft \+ overshoot \+ 30/
  );
});
