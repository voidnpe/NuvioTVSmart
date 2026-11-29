// Ambient Mode asks every second. The live lists stay current by themselves
// and cost nothing while the screen's DOM does not change, where a selector
// query walked the whole Home each time (about a millisecond per second on
// a QN90C, on the main thread).
const TRAILER_CLASSES = ["home-inline-trailer-video", "home-inline-trailer-frame"];
const trailerLists = new WeakMap();

function trailerNodes(container) {
  if (!container) return [];
  if (typeof container.getElementsByClassName !== "function") {
    return Array.from(container.querySelectorAll?.(".home-inline-trailer-video, .home-inline-trailer-frame") || []);
  }
  let lists = trailerLists.get(container);
  if (!lists) {
    lists = TRAILER_CLASSES.map((name) => container.getElementsByClassName(name));
    trailerLists.set(container, lists);
  }
  return lists.flatMap((list) => Array.from(list));
}

// Read playback state, rather than treating a mounted/loading trailer as playing.
export function isAmbientTrailerPlaying(screen) {
  if (screen?.isTrailerPlaying && typeof screen.getTrailerPlaybackSnapshot === "function") {
    const state = screen.getTrailerPlaybackSnapshot();
    if (state && !state.paused && !state.loading) return true;
  }
  for (const node of trailerNodes(screen?.container)) {
    if (!node.isConnected) continue;
    if (node.tagName === "VIDEO") {
      if (!node.paused && !node.ended && node.readyState >= 2 && node.dataset?.ambientTrailerLooped !== "true") return true;
    } else if (node.dataset.ambientTrailerPlaying === "true") return true;
  }
  return false;
}
