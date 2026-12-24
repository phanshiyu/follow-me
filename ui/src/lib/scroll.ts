// Landing a jump exactly. Commit bodies away from the screen are skipped (content-visibility), so
// their height is an estimate until they come near, and the target can move after the scroll.

/** The reader's own input, which ends a correction: the page is theirs again. */
const OWN = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
/** A target that has held still this many frames has landed. */
const CALM_FRAMES = 4;
/** A target that cannot reach its place, at the end of the document, is left after this many. */
const MAX_FRAMES = 40;

let cancel: (() => void) | null = null;
/** The correction of the jump in flight, if any. */
let again: (() => void) | null = null;

/**
 * For whoever has just made something taller or shorter outside a frame, such as the margin making
 * room under a commit: a jump in flight corrects at once, not at the next frame.
 */
export function keepPlace(): void {
  again?.();
}

/** Moves the page by `off()` if the target is out of place, and says whether it had to. */
function correct(off: () => number): boolean {
  const by = off();
  if (Math.abs(by) < 1) return false;
  window.scrollBy(0, by);
  return true;
}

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
  // A glide this jump cut short can still move the page in the first frame, so that is not taken
  // for someone else's scroll; the reader's own input ends the correction at any time.
  const gone = () => (frames > 0 && window.scrollY !== at) || !target.isConnected;
  // The page changes size in a frame's layout, after its frame callbacks have run, such as when the
  // browser draws a commit it had skipped. Corrected here, that frame is painted in place; left to
  // the next tick, the reader would see one frame of the page out of place.
  const inPlace = () => {
    if (gone()) return stop();
    if (correct(off)) calm = 0;
    at = window.scrollY;
  };
  const resized = new ResizeObserver(inPlace);
  const stop = () => {
    again = null;
    resized.disconnect();
    cancelAnimationFrame(frame);
    for (const type of OWN) window.removeEventListener(type, stop, true);
    root.style.removeProperty("overflow-anchor");
    cancel = null;
  };
  const tick = () => {
    if (gone()) return stop();
    correct(off);
    // Held still: on target, or as near as the end of the document lets it come.
    calm = window.scrollY === at ? calm + 1 : 0;
    at = window.scrollY;
    frames += 1;
    if (calm < CALM_FRAMES && frames < MAX_FRAMES) frame = requestAnimationFrame(tick);
    else stop();
  };
  for (const type of OWN) window.addEventListener(type, stop, true);
  cancel = stop;
  again = inPlace;
  resized.observe(document.body);
  frame = requestAnimationFrame(tick);
}

/** Scrolls by `off()` now and keeps correcting until `target` stays put. */
export function scrollSettled(target: Element, off: () => number): void {
  window.scrollBy(0, off());
  settle(target, off);
}

/** How long a glide waits for the browser to say it has ended. */
const GLIDE_MS = 700;

/**
 * Glides by `off()` and settles once there, calling `landed`. A later jump or the reader's own input
 * calls the landing off, so it never drags them back.
 */
export function glideSettled(target: Element, off: () => number, landed: () => void): void {
  cancel?.();
  window.scrollBy({ top: off(), behavior: "smooth" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drop = () => {
    clearTimeout(timer);
    window.removeEventListener("scrollend", land);
    for (const type of OWN) window.removeEventListener(type, drop, true);
    cancel = null;
  };
  const land = () => {
    drop();
    settle(target, off);
    landed();
  };
  window.addEventListener("scrollend", land);
  timer = setTimeout(land, GLIDE_MS);
  for (const type of OWN) window.addEventListener(type, drop, true);
  cancel = drop;
}

/** Scrolls an element to the middle of the screen and keeps it there while the page settles. */
export function scrollToMiddle(element: Element): void {
  element.scrollIntoView({ block: "center" });
  settle(element, () => {
    const box = element.getBoundingClientRect();
    return box.top + box.height / 2 - window.innerHeight / 2;
  });
}
