const TRAILER_SELECTOR = ".home-inline-trailer-video, .home-inline-trailer-frame";

// Ambient Mode asks every second. Home records each layer it mounts a
// trailer into (mountedHomeTrailerLayers), so only those small subtrees are
// searched; a query over the whole screen walked thousands of nodes each
// second, about 2.5 ms on a QN90C while the viewer navigated. A Home with no
// trailer layer has no trailer. Other screens keep the query.
function trailerNodes(screen) {
  if (typeof screen?.getHomeTrailerLayers === "function") {
    const layers = screen.mountedHomeTrailerLayers;
    if (!(layers instanceof Set)) return [];
    const nodes = [];
    layers.forEach((layer) => {
      if (layer?.isConnected === false) return;
      layer?.querySelectorAll?.(TRAILER_SELECTOR).forEach((node) => nodes.push(node));
    });
    return nodes;
  }
  return Array.from(screen?.container?.querySelectorAll?.(TRAILER_SELECTOR) || []);
}

// Read playback state, rather than treating a mounted/loading trailer as playing.
export function isAmbientTrailerPlaying(screen) {
  if (screen?.isTrailerPlaying && typeof screen.getTrailerPlaybackSnapshot === "function") {
    const state = screen.getTrailerPlaybackSnapshot();
    if (state && !state.paused && !state.loading) return true;
  }
  for (const node of trailerNodes(screen)) {
    if (!node.isConnected) continue;
    if (node.tagName === "VIDEO") {
      if (!node.paused && !node.ended && node.readyState >= 2 && node.dataset?.ambientTrailerLooped !== "true") return true;
    } else if (node.dataset.ambientTrailerPlaying === "true") return true;
  }
  return false;
}
