// A frame that scrolls its own content, such as a wide table or a long conversation. While it
// scrolls it is a stop for the keyboard and a named region, so every part of it can be reached;
// while it fits it is neither, and costs the keyboard nothing.

/** Whether a frame's content runs past it on one axis, by more than rounding. */
export function overflows(el: Element, axis: "x" | "y"): boolean {
  return axis === "x" ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1;
}

/** Makes `el` a named, focusable region while `scrolls`, and a plain element otherwise. */
export function markScroller(el: HTMLElement, label: string, scrolls: boolean): void {
  if (scrolls) {
    if (el.getAttribute("tabindex") !== "0") el.setAttribute("tabindex", "0");
    if (el.getAttribute("role") !== "region") el.setAttribute("role", "region");
    if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label);
    return;
  }
  el.removeAttribute("tabindex");
  el.removeAttribute("role");
  el.removeAttribute("aria-label");
}

/** The frames in rendered markdown that scroll sideways, each with the name it takes. */
export const FRAMES: readonly { readonly selector: string; readonly label: string }[] = [
  { selector: "[data-scroll=table]", label: "Table" },
  { selector: "pre", label: "Code" },
];

/**
 * Where a capped conversation rests so its newest words are in view: at the bottom, or at the top
 * of the newest turn when that turn is taller than the frame, so a long answer opens at its first
 * line. `newest.top` is measured from the top of the content.
 */
export function restingTop(
  frame: { readonly scrollHeight: number; readonly clientHeight: number },
  newest: { readonly top: number; readonly height: number } | null,
): number {
  const bottom = Math.max(0, frame.scrollHeight - frame.clientHeight);
  if (newest === null || newest.height <= frame.clientHeight) return bottom;
  return Math.min(bottom, Math.max(0, newest.top));
}
