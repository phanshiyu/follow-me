import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { announce } from "./lib/announce.ts";
import { commitKey } from "./lib/commit.ts";
import type { BoxKind } from "./lib/compose.ts";
import type { PageCoverage } from "./lib/coverage.ts";
import type { Spot } from "./lib/history.ts";
import { flash } from "./lib/jump.ts";
import { indexOpenAtStart } from "./lib/outline.ts";
import type { Pick } from "./lib/selection.ts";
import { loadSet, saveSet } from "./lib/storage.ts";
import type { ProjectedCommit, UnitId } from "./lib/wire.ts";

/** Rows picked in one hunk of one commit. Only one pick exists on the page at a time. */
export type PagePick = Pick & { readonly commit: number; readonly unit: UnitId };

import { useCoverageData, useReview } from "./store.tsx";

type Page = {
  isViewed(commit: ProjectedCommit): boolean;
  setViewed(commit: ProjectedCommit, viewed: boolean): void;
  isFileViewed(commit: ProjectedCommit, path: string): boolean;
  setFileViewed(commit: ProjectedCommit, path: string, viewed: boolean): void;
  /** Threads the reviewer resolved: earlier versions' questions on the server, the rest here. */
  readonly resolved: ReadonlySet<string>;
  setLocallyResolved(id: string, resolved: boolean): void;
  readonly pick: PagePick | null;
  setPick(pick: PagePick | null): void;
  /** The comment box under the pick, open with the kind its button chose. */
  readonly box: BoxKind | null;
  /** What the box starts with, when an action wrote it a first line. */
  readonly boxBody: string | null;
  setBox(box: BoxKind | null, body?: string): void;
  /** Native notifications for the agent's answers while the tab is in the background. */
  readonly notify: boolean;
  /** Turning it on asks the browser for permission, once, here and nowhere else. */
  setNotify(on: boolean): Promise<void>;
  /** The index column beside the document; collapsed, it is a rail of numbers. */
  readonly indexOpen: boolean;
  setIndexOpen(open: boolean): void;
  /**
   * Whether a commit, or one of its files, shows its code although marked Viewed: a jump to a
   * definition opens what it lands in without taking the mark away.
   */
  isRevealed(commit: number, path?: string): boolean;
  reveal(commit: number, path: string): void;
  /** Closes again what reveal opened, as a walkthrough does when it ends. */
  conceal(commit: number, path: string): void;
  /** Coverage marks and figures, on unless the reviewer hid them in this session. */
  readonly coverageOn: boolean;
  setCoverageOn(on: boolean): void;
};

const PageContext = createContext<Page | null>(null);

/**
 * The commit at the reading line, in its own context: it changes on scroll, and only the few
 * places that show it (the picker, the index, the overview) should render again when it does.
 */
const CurrentContext = createContext(0);

export function useCurrent(): number {
  return useContext(CurrentContext);
}

export function usePage(): Page {
  const page = useContext(PageContext);
  if (page === null) throw new Error("usePage outside PageProvider");
  return page;
}

/** The run's marks and tallies as the page shows them, or null when there are none or they are hidden. */
export function useCoverage(): PageCoverage | null {
  const data = useCoverageData();
  return usePage().coverageOn ? data : null;
}

/** The page header bar's own height. Banners under it add to the chrome; see chromePx. */
export const HEADER_PX = 52;

/** A chapter's running head, which sticks under the chrome. */
export const RUNNING_HEAD_PX = 36;

/**
 * How much of the viewport's top the sticky chrome covers: the header bar and any banner under it.
 * ReviewPage keeps the same figure in the --chrome-h CSS variable for the sticky offsets.
 */
export function chromePx(): number {
  const chrome = document.querySelector<HTMLElement>("[data-chrome]");
  return chrome === null ? HEADER_PX : chrome.getBoundingClientRect().height;
}

export type WriteGate = {
  /** False once the review ended or while the server is away: nothing written would be kept. */
  readonly canWrite: boolean;
  /** Why the write controls are off, for their tooltip; null while they work. */
  readonly reason: string | null;
};

/** Whether the page can save anything now, and why not when it cannot. */
export function useWriteGate(): WriteGate {
  const { ended, reconnecting } = useReview();
  return useMemo(() => {
    if (ended)
      return { canWrite: false, reason: "This review has ended, so nothing more can be saved." };
    if (reconnecting)
      return {
        canWrite: false,
        reason: "Reconnecting to follow-me. Your drafts are kept; try again in a moment.",
      };
    return { canWrite: true, reason: null };
  }, [ended, reconnecting]);
}

/** The commit's heading: stream A's h2#commit-N-heading once it lands, else the title h2. */
function headingOf(index: number): HTMLElement | null {
  return (
    document.getElementById(`commit-${index + 1}-heading`) ??
    document.getElementById(`commit-${index + 1}-title`)
  );
}

/** A short highlight on the chapter's numeral, so the eye finds where a jump landed. */
function markArrival(index: number): void {
  const badge = document.querySelector(`#commit-${index + 1} [data-folio]`);
  if (badge !== null) flash(badge, "commit-arrive");
}

/** How far a smooth scroll may travel before a jump teleports instead: three screens. */
const SMOOTH_SCREENS = 3;

/**
 * Brings a commit under the header and moves focus to its heading, so the next Tab starts there
 * and a screen reader names it. A jump the pointer asked for glides when it is short and motion is
 * allowed; one from the keyboard lands at once, with only the ring on its number as a cue.
 */
/** Fired with the commit's index the moment a jump to it starts. */
const ARRIVING = "follow-me:arriving";

export function scrollToCommit(index: number, how: { smooth?: boolean } = {}): void {
  const section = document.getElementById(`commit-${index + 1}`);
  if (section === null) return;
  const by = section.getBoundingClientRect().top - chromePx();
  const smooth =
    how.smooth === true &&
    Math.abs(by) <= SMOOTH_SCREENS * window.innerHeight &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // The page knows where it is going now, not a frame later when the scroll is measured, so a
  // quick j j k steps from here and not from where the page was.
  window.dispatchEvent(new CustomEvent(ARRIVING, { detail: index }));
  const heading = headingOf(index);
  // Until every heading carries tabIndex={-1}, give it one so focus can land there.
  if (heading !== null && !heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading?.focus({ preventScroll: true });
  if (!smooth) {
    window.scrollBy(0, by);
    markArrival(index);
    return;
  }
  window.scrollBy({ top: by, behavior: "smooth" });
  let landed = false;
  const land = () => {
    if (landed) return;
    landed = true;
    markArrival(index);
  };
  window.addEventListener("scrollend", land, { once: true });
  setTimeout(land, 700);
}

/** Centres a card, flashes it and gives it focus, so the next Tab starts there. */
export function landOn(card: HTMLElement): void {
  card.scrollIntoView({ block: "center" });
  if (!card.hasAttribute("tabindex")) card.tabIndex = -1;
  card.focus({ preventScroll: true });
  flash(card);
}

/** A thread's or concern's card when it is on the page, else the commit it belongs to. */
export function goToThread(id: string, commit: number | null): void {
  const card = document.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(id)}"]`);
  if (card !== null) landOn(card);
  else if (commit !== null) scrollToCommit(commit);
}

/** A file's code in a commit, under the sticky headers, with focus on its first row. */
export function goToFile(commit: number, path: string): void {
  const rows = document.querySelector<HTMLElement>(
    `#commit-${commit + 1} [role="listbox"][aria-label="Rows of ${CSS.escape(path)}"]`,
  );
  if (rows === null) {
    scrollToCommit(commit);
    return;
  }
  // The chapter's running head and the file heading stick under the page chrome; land below them.
  window.scrollBy(0, rows.getBoundingClientRect().top - chromePx() - RUNNING_HEAD_PX - 48);
  rows.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus({ preventScroll: true });
  flash(rows, "row-flash");
}

/** A click from the pointer has a detail count; Enter or Space on a button has none. */
export function fromPointer(event: { readonly detail: number }): boolean {
  return event.detail > 0;
}

/** The commit section at the top of the viewport and how far it has scrolled under the header. */
export function spotOfViewport(): Spot {
  let spot: Spot | null = null;
  const chrome = chromePx();
  for (const section of document.querySelectorAll<HTMLElement>("section[data-commit]")) {
    const top = section.getBoundingClientRect().top;
    // Above the first commit, the spot is how far below the header that commit starts.
    if (top > chrome + 1 && spot !== null) break;
    spot = { commit: Number(section.dataset["commit"]), offset: chrome - top };
    if (top > chrome + 1) break;
  }
  return spot ?? { commit: 0, offset: 0 };
}

export function scrollToSpot(spot: Spot): void {
  const section = document.getElementById(`commit-${spot.commit + 1}`);
  if (section === null) return;
  window.scrollBy(0, section.getBoundingClientRect().top - chromePx() + spot.offset);
}

/**
 * The last commit section whose top has passed the reading line, a third of the way down the
 * screen. A jump centres its target, so the header edge would still sit in the commit left behind.
 */
function useCurrentCommit(): number {
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const chrome = chromePx();
      const line = chrome + (window.innerHeight - chrome) / 3;
      const sections = document.querySelectorAll<HTMLElement>("section[data-commit]");
      let at = 0;
      for (const section of sections) {
        if (section.getBoundingClientRect().top > line) break;
        at = Number(section.dataset["commit"]);
      }
      setCurrent(at);
    };
    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    const onArriving = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === "number")
        setCurrent(event.detail);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener(ARRIVING, onArriving);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener(ARRIVING, onArriving);
      cancelAnimationFrame(frame);
    };
  }, []);
  return current;
}

/**
 * Marks that live in the browser: Viewed on commits and files. A mark is keyed by the commit's
 * units and selections, so a new plan version that changes a commit clears its mark.
 */
export function PageProvider({ children }: { children: ReactNode }) {
  const { state } = useReview();
  const current = useCurrentCommit();
  const [viewed, setViewedSet] = useState(() => loadSet("viewed"));
  const [local, setLocal] = useState(() => loadSet("resolved"));
  const [pick, setPickState] = useState<PagePick | null>(null);
  const [box, setBoxState] = useState<{ kind: BoxKind; body: string | null } | null>(null);
  const setBox = useCallback(
    (kind: BoxKind | null, body?: string) =>
      setBoxState(kind === null ? null : { kind, body: body ?? null }),
    [],
  );
  const [notify, setNotifyState] = useState(
    () =>
      loadSet("prefs").has("notify") &&
      "Notification" in window &&
      Notification.permission === "granted",
  );
  const setNotify = useCallback(async (on: boolean) => {
    const granted =
      on && "Notification" in window && (await Notification.requestPermission()) === "granted";
    setNotifyState(granted);
    saveSet("prefs", new Set(granted ? ["notify"] : []));
  }, []);
  const [indexOpen, setIndexOpenState] = useState(() =>
    indexOpenAtStart(loadSet("index"), window.innerWidth),
  );
  const setIndexOpen = useCallback((open: boolean) => {
    setIndexOpenState(open);
    saveSet("index", new Set([open ? "open" : "closed"]));
  }, []);
  const [coverageOn, setCoverageOnState] = useState(() => !loadSet("coverage").has("off"));
  const setCoverageOn = useCallback((on: boolean) => {
    setCoverageOnState(on);
    saveSet("coverage", new Set(on ? [] : ["off"]));
  }, []);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const reveal = useCallback(
    (commit: number, path: string) =>
      setRevealed((before) => new Set([...before, `${commit}`, `${commit}|${path}`])),
    [],
  );
  const conceal = useCallback(
    (commit: number, path: string) =>
      setRevealed(
        (before) =>
          new Set([...before].filter((key) => key !== `${commit}` && key !== `${commit}|${path}`)),
      ),
    [],
  );
  const setPick = useCallback((next: PagePick | null) => {
    setPickState(next);
    if (next === null) setBoxState(null);
  }, []);
  const setLocallyResolved = useCallback((id: string, on: boolean) => {
    setLocal((before) => {
      const next = new Set(before);
      if (on) next.add(id);
      else next.delete(id);
      saveSet("resolved", next);
      return next;
    });
  }, []);

  const toggle = useCallback((key: string, on: boolean) => {
    setViewedSet((before) => {
      const next = new Set(before);
      if (on) next.add(key);
      else next.delete(key);
      saveSet("viewed", next);
      return next;
    });
  }, []);

  const page = useMemo<Page>(() => {
    const fileKey = (commit: ProjectedCommit, path: string) => `${commitKey(commit)}|${path}`;
    return {
      isViewed: (commit) => viewed.has(commitKey(commit)),
      setViewed: (commit, on) => {
        toggle(commitKey(commit), on);
        if (!on) {
          announce(`Commit ${commit.index + 1} marked not viewed.`);
          return;
        }
        const next = state.commits.find((c) => c.index > commit.index && !viewed.has(commitKey(c)));
        const total = state.commits.length;
        announce(
          next === undefined
            ? `Viewed. Commit ${commit.index + 1} of ${total}.`
            : `Viewed. Next: commit ${next.index + 1} of ${total}.`,
        );
        if (next !== undefined) requestAnimationFrame(() => scrollToCommit(next.index));
      },
      isFileViewed: (commit, path) => viewed.has(fileKey(commit, path)),
      setFileViewed: (commit, path, on) => toggle(fileKey(commit, path), on),
      resolved: new Set([...state.resolved, ...local]),
      setLocallyResolved,
      pick,
      setPick,
      box: pick === null ? null : (box?.kind ?? null),
      boxBody: pick === null ? null : (box?.body ?? null),
      setBox,
      notify,
      setNotify,
      indexOpen,
      setIndexOpen,
      isRevealed: (commit, path) =>
        revealed.has(path === undefined ? `${commit}` : `${commit}|${path}`),
      reveal,
      conceal,
      coverageOn,
      setCoverageOn,
    };
  }, [
    viewed,
    toggle,
    state.commits,
    state.resolved,
    local,
    setLocallyResolved,
    pick,
    setPick,
    box,
    setBox,
    notify,
    setNotify,
    indexOpen,
    setIndexOpen,
    revealed,
    reveal,
    conceal,
    coverageOn,
    setCoverageOn,
  ]);

  return (
    <CurrentContext value={current}>
      <PageContext value={page}>{children}</PageContext>
    </CurrentContext>
  );
}
