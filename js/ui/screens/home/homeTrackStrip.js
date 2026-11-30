// On Tizen the cards of a Home row sit in one strip inside the track, so the
// camera can move them with a compositor transform while the track keeps the
// scroll position (homeScreenMethods-02). The track stays the flex container
// and the strip its only item, laid out with the track's gap and alignment:
// the cards land on the same pixels. Engines without flex gap keep the cards
// directly in the track, where their spacing fallbacks expect them.
export function isHomeTrackStripEnabled(root = globalThis.document?.documentElement) {
  const classes = root?.classList;
  return Boolean(classes?.contains?.("tizen-tv") && !classes.contains("no-flex-gap"));
}

export function wrapHomeTrackCards(cardsMarkup) {
  return isHomeTrackStripEnabled()
    ? `<div class="home-track-strip">${cardsMarkup}</div>`
    : cardsMarkup;
}

/**
 * A card's left edge in its track's content coordinates (what scrollLeft
 * aligns), from layout offsets alone. The strip is a layer (will-change:
 * transform), which makes it the cards' offsetParent, so its own offset in the
 * track is added. Null when the card is placed some other way.
 */
export function getTrackCardOffsetLeft(card, track) {
  const parent = card?.offsetParent;
  if (!parent) return null;
  if (parent === track) return Number(card.offsetLeft || 0);
  if (parent.parentNode === track && parent.classList?.contains?.("home-track-strip")) {
    return Number(card.offsetLeft || 0) + Number(parent.offsetLeft || 0);
  }
  return null;
}

/** Where new cards of a track go: its strip when it has one. */
export function getHomeTrackCardParent(track) {
  return track?.querySelector?.(":scope > .home-track-strip") || track;
}
