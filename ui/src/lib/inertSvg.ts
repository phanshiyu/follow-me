// A diagram may come from a stranger's branch, and Mermaid writes links and images into what it
// draws. This is the page's own pass over the SVG before it goes on screen, so that nothing in a
// drawing can load, navigate, run or restyle the page, whatever Mermaid lets through. It keeps what
// Mermaid's drawings are made of and drops the rest.

import DOMPurify from "dompurify";

/** What a style attribute may set, besides custom properties. */
const PROPERTIES = new Set([
  "color",
  "fill",
  "fill-opacity",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "height",
  "letter-spacing",
  "max-width",
  "mix-blend-mode",
  "opacity",
  "rx",
  "ry",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-opacity",
  "stroke-width",
  "text-decoration",
  "width",
]);

/**
 * The functions a value may call: colours, sums and transforms, and url() into the drawing. The
 * empty name is a bare parenthesis inside a sum.
 */
const FUNCTIONS = new Set([
  "",
  "calc",
  "clamp",
  "color",
  "color-mix",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "light-dark",
  "matrix",
  "oklab",
  "oklch",
  "rgb",
  "rgba",
  "rotate",
  "scale",
  "skewx",
  "skewy",
  "translate",
  "url",
  "var",
]);

/** A function call: whatever word stands right before a parenthesis. */
const CALL = /([^\s(),;:'"/*+]*)\(/g;

/** Whether a CSS value reaches for nothing outside the drawing. */
function harmless(value: string): boolean {
  // A backslash can spell a name so that it is not seen here, and Mermaid writes none.
  if (value.includes("\\")) return false;
  return [...value.matchAll(CALL)].every((call) => {
    const [found, name = ""] = call;
    const called = name.toLowerCase();
    if (called !== "url") return FUNCTIONS.has(called);
    return /^\s*["']?#/.test(value.slice(call.index + found.length));
  });
}

/** One declaration of a style attribute, such as "fill:red". */
function allowed(declaration: string): boolean {
  const colon = declaration.indexOf(":");
  const property = declaration.slice(0, colon).trim().toLowerCase();
  if (colon < 0 || !(property.startsWith("--") || PROPERTIES.has(property))) return false;
  return harmless(declaration.slice(colon + 1));
}

/** An instance of its own, so its hook touches no one else's. Made on first use: it needs a window. */
let sanitiser: typeof DOMPurify | null = null;

function purify(): typeof DOMPurify {
  if (sanitiser !== null) return sanitiser;
  sanitiser = DOMPurify(window);
  sanitiser.addHook("uponSanitizeAttribute", (_node, data) => {
    // These hold the diagram's own words, which style nothing.
    if (/^(data|aria)-/.test(data.attrName)) return;
    if (data.attrName === "style") {
      data.attrValue = data.attrValue.split(";").filter(allowed).join(";");
    } else if (!harmless(data.attrValue)) data.keepAttr = false;
  });
  return sanitiser;
}

export function inertSvg(svg: string): string {
  return purify().sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    // A link takes the reader away, an image is fetched as soon as it is drawn, and a style sheet
    // reaches the whole page. A link's words stay. The SVG profile already leaves out <use> and
    // <foreignObject>.
    FORBID_TAGS: ["a", "image", "style"],
    FORBID_ATTR: ["href", "xlink:href"],
    // Says to a screen reader what the drawing is.
    ADD_ATTR: ["role"],
  });
}
