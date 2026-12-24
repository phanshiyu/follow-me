// Landing a jump exactly. Commit bodies away from the screen are skipped (content-visibility), so
// their height is an estimate until they come near, and the target can move after the scroll.

/** The reader's own input, which ends a correction: the page is theirs again. */
const OWN = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
/** A target that has held still this many frames has landed. */
const CALM_FRAMES = 4;
/** A target that cannot reach its place, at the end of the document, is left after this many. */
const MAX_FRAMES = 40;

let cancel: (() => void) | null = null;

/**
 * Keeps correcting a jump while the page around it takes its real size. `off` is how far `target`
 * still is from where it belongs. Any other scroll ends it, as the reader's input does, and so
 * does the target leaving the page, which would read as ever further off.
 */
export function settle(target: Element, off: () => number): void {
  cancel?.();
  const root = document.documentElement;
  // With the browser's own anchoring off, only someone else scrolling moves the page under us.
  root.style.overflowAnchor = "none";
  let at = window.scrollY;
  let frames = 0;
  let calm = 0;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const type of OWN) window.removeEventListener(type, stop, true);
    root.style.removeProperty("overflow-anchor");
    cancel = null;
  };
  const tick = () => {
    if (window.scrollY !== at || !target.isConnected) return stop();
    const by = off();
    if (Math.abs(by) >= 1) window.scrollBy(0, by);
    // Held still: on target, or as near as the end of the document lets it come.
    calm = window.scrollY === at ? calm + 1 : 0;
    at = window.scrollY;
    frames += 1;
    if (calm < CALM_FRAMES && frames < MAX_FRAMES) frame = requestAnimationFrame(tick);
    else stop();
  };
  for (const type of OWN) window.addEventListener(type, stop, true);
  cancel = stop;
  frame = requestAnimationFrame(tick);
}

/** Scrolls by `off()` now and keeps correcting until `target` stays put. */
export function scrollSettled(target: Element, off: () => number): void {
  window.scrollBy(0, off());
  settle(target, off);
}

/** Scrolls an element to the middle of the screen and keeps it there while the page settles. */
export function scrollToMiddle(element: Element): void {
  element.scrollIntoView({ block: "center" });
  settle(element, () => {
    const box = element.getBoundingClientRect();
    return box.top + box.height / 2 - window.innerHeight / 2;
  });
}
