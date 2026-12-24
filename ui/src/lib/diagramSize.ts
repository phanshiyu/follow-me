// How big a diagram is drawn. Pure arithmetic first, then the one pass that reads the SVG.

/** A diagram that has to scroll keeps its text at least this big. */
export const MIN_TEXT_PX = 12;
/** The smallest size on the page's type scale: as far as text shrinks to show a drawing whole. */
export const WHOLE_TEXT_PX = 11;

/** Room kept around what is drawn, so a badge or an outline on the edge is whole. */
export const DRAWING_PAD = 12;

/** A drawing's own size in its units, and the size of its smallest text in them. */
export type Drawing = { readonly w: number; readonly h: number; readonly text: number };

/**
 * The scale to show a drawing at when `fit` is the one that shows all of it. That one is taken
 * while it keeps the smallest text at WHOLE_TEXT_PX or more. Below that the drawing is not shrunk
 * to fit: it is shown with its text at MIN_TEXT_PX, to be scrolled or panned.
 */
export function readableScale(drawing: Drawing, fit: number): number {
  return fit >= WHOLE_TEXT_PX / drawing.text ? fit : MIN_TEXT_PX / drawing.text;
}

/**
 * The scale a diagram is shown at on the page: its own size where `width` holds it, which is
 * larger than drawn if its text is under MIN_TEXT_PX there.
 */
export function inlineScale(drawing: Drawing, width: number): number {
  const own = Math.max(1, MIN_TEXT_PX / drawing.text);
  return readableScale(drawing, Math.min(own, width / drawing.w));
}

/** The smallest text in the drawing, in its own units: what limits how small it may be shown. */
function smallestText(svg: SVGSVGElement): number {
  let smallest = Number.POSITIVE_INFINITY;
  for (const el of svg.querySelectorAll("text, tspan, foreignObject *")) {
    const own = [...el.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
    );
    if (!own) continue;
    const size = Number.parseFloat(getComputedStyle(el).fontSize);
    if (size > 0) smallest = Math.min(smallest, size);
  }
  // A drawing without text may be shown at any size; it is taken as set in the page's 13px.
  return Number.isFinite(smallest) ? smallest : 13;
}

/** How far right of its lifeline a message to self starts. */
const SELF_MESSAGE_GAP = 8;

/**
 * Mermaid centres a message to self on the lifeline, so the line runs through the words. Those
 * words start just right of it instead. A message to self is the one kind drawn as a path, a loop
 * out and back, with its words just before it.
 */
function clearSelfMessages(svg: SVGSVGElement): void {
  for (const loop of svg.querySelectorAll("path.messageLine0, path.messageLine1")) {
    const start = /^M\s*([-\d.]+)/.exec(loop.getAttribute("d") ?? "")?.[1];
    if (start === undefined) continue;
    const x = String(Number(start) + SELF_MESSAGE_GAP);
    for (
      let words = loop.previousElementSibling;
      words?.classList.contains("messageText") === true;
      words = words.previousElementSibling
    ) {
      for (const at of [words, ...words.querySelectorAll("tspan")]) at.setAttribute("x", x);
      words.setAttribute("text-anchor", "start");
      // Mermaid anchors it in a style rule too, which an attribute does not override.
      words.setAttribute("style", `${words.getAttribute("style") ?? ""}; text-anchor: start`);
    }
  }
}

type Box = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

/** How far past Mermaid's own viewBox the page's badges and outlines may reach. */
const DECORATION_REACH = 16;

/** The viewBox Mermaid gave the SVG, kept aside so a later crop starts from it again. */
function drawnBox(svg: SVGSVGElement): Box | null {
  const box = svg.getAttribute("data-drawn-box") ?? svg.getAttribute("viewBox") ?? "";
  svg.setAttribute("data-drawn-box", box);
  const [x = Number.NaN, y = Number.NaN, w = Number.NaN, h = Number.NaN] = box
    .split(/[\s,]+/)
    .map(Number);
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/**
 * Crops the SVG's viewBox to what is drawn, with DRAWING_PAD around it, and says how big that is.
 * What Mermaid left outside its own viewBox, such as a lifeline that runs far past the last
 * message, stays outside. Null while the drawing is not laid out, as inside a closed disclosure.
 */
export function cropDrawing(svg: SVGSVGElement): Drawing | null {
  clearSelfMessages(svg);
  const seen = svg.getBBox();
  if (seen.width <= 0 || seen.height <= 0) return null;
  const own = drawnBox(svg);
  const reach = DECORATION_REACH;
  const left = own === null ? seen.x : Math.max(seen.x, own.x - reach);
  const top = own === null ? seen.y : Math.max(seen.y, own.y - reach);
  const right = seen.x + seen.width;
  const bottom = seen.y + seen.height;
  const x = left - DRAWING_PAD;
  const y = top - DRAWING_PAD;
  const w = (own === null ? right : Math.min(right, own.x + own.w + reach)) + DRAWING_PAD - x;
  const h = (own === null ? bottom : Math.min(bottom, own.y + own.h + reach)) + DRAWING_PAD - y;
  svg.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);
  svg.style.maxWidth = "none";
  return { w, h, text: smallestText(svg) };
}
