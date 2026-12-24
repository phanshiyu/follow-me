// Keeps the reader where they are while the page changes around them: what was on screen stays at
// the same height, and focus stays on its row. Browsers that anchor scrolling do part of this;
// Safari does none of it.

/** What can be held on to, nearest the line itself first. */
const ANCHORS = "[data-rid], [data-thread-id], [data-file-head], h2, section[data-commit]";
/** How far apart the screen is probed for something to hold. */
const STEP = 24;

type Held = { readonly element: Element; readonly top: number };

/** Things on screen from just under the header down, to measure the move by. */
function onScreen(): Held[] {
  const chrome = document.querySelector("[data-chrome]")?.getBoundingClientRect().bottom ?? 0;
  const main = document.querySelector("main")?.getBoundingClientRect();
  const x = main === undefined ? window.innerWidth / 2 : main.left + main.width * 0.4;
  const found: Held[] = [];
  const seen = new Set<Element>();
  for (let y = chrome + 40; y < window.innerHeight && found.length < 6; y += STEP) {
    const element = document.elementFromPoint(x, y)?.closest(ANCHORS);
    if (element === null || element === undefined || seen.has(element)) continue;
    seen.add(element);
    const { top } = element.getBoundingClientRect();
    // Something stuck under the header does not move with the page.
    if (top > chrome + 1) found.push({ element, top });
  }
  return found;
}

/** The row holding focus, by name, to find it again if the change replaced it. */
function focusedRow(): {
  readonly path: string;
  readonly rid: string;
  readonly at: Element;
} | null {
  const at = document.activeElement;
  const rid = at?.getAttribute("data-rid");
  const path = at?.closest("[data-path]")?.getAttribute("data-path");
  return at && typeof rid === "string" && typeof path === "string" ? { path, rid, at } : null;
}

/** Notes where the reader is before a change; the returned function puts them back after it. */
export function holdPlace(): () => void {
  const root = document.documentElement;
  // At the very top there is nothing above to move the reader.
  const held = window.scrollY > 0 ? onScreen() : [];
  const row = focusedRow();
  root.style.overflowAnchor = "none";
  return () => putBack(held, row);
}

function putBack(held: readonly Held[], row: ReturnType<typeof focusedRow>): void {
  const root = document.documentElement;
  const still = held.find(({ element }) => element.isConnected);
  if (still !== undefined) {
    const by = still.element.getBoundingClientRect().top - still.top;
    if (Math.abs(by) >= 1) window.scrollBy({ top: by, behavior: "instant" });
  }
  root.style.overflowAnchor = "";
  if (row === null || row.at.isConnected) return;
  const again = document.querySelector<HTMLElement>(
    `[data-path="${CSS.escape(row.path)}"] [data-rid="${CSS.escape(row.rid)}"]`,
  );
  again?.focus({ preventScroll: true });
}

/** The paths with code on screen. */
export function filesOnScreen(): ReadonlySet<string> {
  const shown = [...document.querySelectorAll("[data-path]")].filter((file) => {
    // A commit skipped off screen is not asked where its files are, which would lay it out.
    if (!file.checkVisibility({ contentVisibilityAuto: true })) return false;
    const { top, bottom, height } = file.getBoundingClientRect();
    return height > 0 && bottom > 0 && top < window.innerHeight;
  });
  return new Set(shown.map((file) => file.getAttribute("data-path") ?? ""));
}
