// Mermaid is a large bundle, so it loads the first time a diagram is on the page. Diagrams take
// the page's own colours and font, and are drawn again when the page turns light or dark.

type Mermaid = typeof import("mermaid").default;

export type Theme = "light" | "dark";

let loading: Promise<Mermaid> | null = null;
let count = 0;
/** The theme Mermaid was last initialised for; it holds one configuration at a time. */
let configured: Theme | null = null;
/** Renders run one at a time, so a theme switch never lands in the middle of one. */
let queue: Promise<unknown> = Promise.resolve();
const drawn = new Map<string, Promise<string>>();

function load(): Promise<Mermaid> {
  loading ??= import("mermaid").then(({ default: mermaid }) => mermaid);
  return loading;
}

/** The page's theme, as main.tsx sets it on the root element. */
export function currentTheme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/** Calls back whenever the page turns light or dark. */
export function onThemeChange(callback: () => void): () => void {
  let last = currentTheme();
  const observer = new MutationObserver(() => {
    const now = currentTheme();
    if (now === last) return;
    last = now;
    callback();
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

/**
 * A page colour token as #rrggbb. The tokens are oklch, which Mermaid's colour maths cannot
 * read, so the browser paints one pixel with it and reads the pixel back.
 */
function hexOf(token: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (value === "" || context === null) return fallback;
  context.fillStyle = fallback;
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** Mermaid's base theme in the page's colours: cards on the card, ink lines, Geist at 13px. */
export function themeVariables(theme: Theme): Record<string, string> {
  const dark = theme === "dark";
  const card = hexOf("--card", dark ? "#171717" : "#ffffff");
  const ink = hexOf("--foreground", dark ? "#fafafa" : "#0a0a0a");
  const muted = hexOf("--muted", dark ? "#262626" : "#f5f5f5");
  const quiet = hexOf("--muted-foreground", dark ? "#a1a1a1" : "#737373");
  const edge = hexOf("--ring", dark ? "#737373" : "#a1a1a1");
  return {
    darkMode: String(dark),
    background: card,
    fontFamily: '"Geist Variable", ui-sans-serif, system-ui, sans-serif',
    fontSize: "13px",
    primaryColor: muted,
    primaryTextColor: ink,
    primaryBorderColor: edge,
    secondaryColor: muted,
    secondaryTextColor: ink,
    secondaryBorderColor: edge,
    tertiaryColor: card,
    tertiaryTextColor: ink,
    tertiaryBorderColor: edge,
    lineColor: quiet,
    textColor: ink,
    mainBkg: muted,
    nodeBorder: edge,
    clusterBkg: card,
    clusterBorder: edge,
    edgeLabelBackground: card,
    titleColor: ink,
    noteBkgColor: muted,
    noteTextColor: ink,
    noteBorderColor: edge,
    actorBkg: muted,
    actorBorder: edge,
    actorTextColor: ink,
    signalColor: quiet,
    signalTextColor: ink,
  };
}

/**
 * The diagram as SVG markup in the page's current theme, which Mermaid sanitises under its
 * strict security level. Each source is drawn once per theme.
 */
export function renderDiagram(source: string, theme: Theme = currentTheme()): Promise<string> {
  const key = `${theme}\n${source}`;
  const cached = drawn.get(key);
  if (cached !== undefined) return cached;
  const next = queue.then(async () => {
    const mermaid = await load();
    if (configured !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: "base",
        themeVariables: themeVariables(theme),
      });
      configured = theme;
    }
    count += 1;
    const { svg } = await mermaid.render(`follow-me-diagram-${count}`, source);
    return svg;
  });
  queue = next.catch(() => undefined);
  drawn.set(key, next);
  // A failure is not kept: the next attempt draws again.
  next.catch(() => drawn.delete(key));
  return next;
}

/** How tall a diagram's placeholder stands while it draws: taller for more edges, 160 to 480px. */
export function placeholderHeight(source: string): number {
  const edges = source.split("\n").filter((line) => /--|==|-\.|~~~/.test(line)).length;
  return Math.max(160, Math.min(480, 80 + 44 * edges));
}
