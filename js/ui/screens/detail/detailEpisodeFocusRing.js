// Tizen rasterizes in software, and each episode card is a layer of its own.
// The focused card's ring (a box-shadow on its thumb) changed both cards'
// paint on every Left or Right, so both were rastered again (about 12 tiles
// per key). On Tizen the ring is one element per episode track, a layer that
// is moved to the focused card; the cards' own paint stays the same on a
// focus move. While the ring does not sit on the focused card (focus came in
// another way, or the track was rendered again) the thumb draws its own ring
// as before (css/components-42.css).
const RING_CLASS = "series-episode-focus-ring";
const TARGET_CLASS = "is-ring-target";

function isRingSupported(root = globalThis.document?.documentElement) {
  if (!root?.classList?.contains?.("tizen-tv")) {
    return false;
  }
  try {
    return Boolean(globalThis.CSS?.supports?.("selector(:has(*))"));
  } catch (_) {
    return false;
  }
}

export function placeEpisodeFocusRing(card) {
  if (!card?.matches?.(".series-episode-card") || !isRingSupported()) {
    return;
  }
  const track = card.closest(".series-episode-track");
  const thumb = card.querySelector(".series-episode-thumb");
  if (!track || !thumb) {
    return;
  }
  let ring = track.querySelector(`:scope > .${RING_CLASS}`);
  if (!ring) {
    ring = track.ownerDocument.createElement("div");
    ring.className = RING_CLASS;
    ring.setAttribute("aria-hidden", "true");
    track.appendChild(ring);
  }
  track.querySelectorAll(`.${TARGET_CLASS}`).forEach((node) => {
    if (node !== card) node.classList.remove(TARGET_CLASS);
  });
  // Writes only what changed: a new size or radius redraws the ring, a new
  // position only moves its layer.
  const style = ring.style;
  const width = `${thumb.offsetWidth}px`;
  const height = `${thumb.offsetHeight}px`;
  const radius = globalThis.getComputedStyle?.(thumb)?.borderRadius || "";
  const transform = `translate(${card.offsetLeft + thumb.offsetLeft}px, ${card.offsetTop + thumb.offsetTop}px)`;
  if (style.width !== width) style.width = width;
  if (style.height !== height) style.height = height;
  if (style.borderRadius !== radius) style.borderRadius = radius;
  if (style.transform !== transform) style.transform = transform;
  card.classList.add(TARGET_CLASS);
}
