import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { announce } from "./lib/announce.ts";
import { commitKey } from "./lib/commit.ts";
import type { BoxKind } from "./lib/compose.ts";
import type { PageCoverage } from "./lib/coverage.ts";
import { type CarriedPick, carryPick } from "./lib/draft.ts";
import { createStore, memoBy, type Store, useSelect } from "./lib/external.ts";
import type { Spot } from "./lib/history.ts";
import { flash } from "./lib/jump.ts";
import type { Layer } from "./lib/messages.ts";
import { indexOpenAtStart } from "./lib/outline.ts";
import { glideSettled, scrollSettled, scrollToMiddle } from "./lib/scroll.ts";
import type { Pick } from "./lib/selection.ts";
import { loadSet, saveSet } from "./lib/storage.ts";
import type { ProjectedCommit } from "./lib/wire.ts";

/** Rows picked in one hunk of one commit. Only one pick exists on the page at a time. */
export type PagePick = Pick & CarriedPick;

import { useActions, useCoverageData, useReviewNow, useReviewSelect } from "./store.tsx";

/** What this browser holds about the page: marks, the pick, what is shown. */
export type PageData = {
  readonly viewed: ReadonlySet<string>;
  /** Threads resolved here only; the server holds the others. */
  readonly local: ReadonlySet<string>;
  readonly pick: PagePick | null;
  readonly box: { readonly kind: BoxKind; readonly body: string | null } | null;
  readonly notify: boolean;
  readonly indexOpen: boolean;
  readonly coverageOn: boolean;
  /** The reply and edit boxes open on threads, "reply|c_x": a thread that moves keeps its box. */
  readonly boxes: ReadonlySet<string>;
  /** "3" for a commit, "3|src/a.ts" for one of its files. */
  readonly revealed: ReadonlySet<string>;
  /** The message editors and sheets of versions open over commits, in the order opened. */
  readonly layers: readonly Layer[];
};

/** What components do to the page. The same object for as long as the page lives. */
export type PageActions = {
  setViewed(commit: ProjectedCommit, viewed: boolean): void;
  setFileViewed(commit: ProjectedCommit, path: string, viewed: boolean): void;
  setLocallyResolved(id: string, resolved: boolean): void;
  setPick(pick: PagePick | null): void;
  setBox(box: BoxKind | null, body?: string): void;
  setOpenBox(key: string, open: boolean): void;
  /** Turning it on asks the browser for permission, once, here and nowhere else. */
  setNotify(on: boolean): Promise<void>;
  setIndexOpen(open: boolean): void;
  reveal(commit: number, path: string): void;
  /** Closes again what reveal opened, as a walkthrough does when it ends. */
  conceal(commit: number, path: string): void;
  setCoverageOn(on: boolean): void;
  setLayers(next: (layers: readonly Layer[]) => readonly Layer[]): void;
};

type Page = PageActions & {
  isViewed(commit: ProjectedCommit): boolean;
  isFileViewed(commit: ProjectedCommit, path: string): boolean;
  /** Threads the reviewer resolved: earlier versions' questions on the server, the rest here. */
  readonly resolved: ReadonlySet<string>;
  readonly pick: PagePick | null;
  /** The comment box under the pick, open with the kind its button chose. */
  readonly box: BoxKind | null;
  /** What the box starts with, when an action wrote it a first line. */
  readonly boxBody: string | null;
  /** Native notifications for the agent's answers while the tab is in the background. */
  readonly notify: boolean;
  /** The index column beside the document; collapsed, it is a rail of numbers. */
  readonly indexOpen: boolean;
  /**
   * Whether a commit, or one of its files, shows its code although marked Viewed: a jump to a
   * definition opens what it lands in without taking the mark away.
   */
  isRevealed(commit: number, path?: string): boolean;
  /** Coverage marks and figures, on unless the reviewer hid them in this session. */
  readonly coverageOn: boolean;
};

type Pages = {
  readonly store: Store<PageData>;
  /** The commit at the reading line, apart: it changes on scroll, and only a few places show it. */
  readonly current: Store<number>;
  readonly actions: PageActions;
};

const PageContext = createContext<Pages | null>(null);

function usePages(): Pages {
  const pages = useContext(PageContext);
  if (pages === null) throw new Error("usePage outside PageProvider");
  return pages;
}

export function useCurrent(): number {
  return useSelect(usePages().current, (current) => current);
}

export const isViewedIn = (data: PageData, commit: ProjectedCommit): boolean =>
  data.viewed.has(commitKey(commit));

export const isFileViewedIn = (data: PageData, commit: ProjectedCommit, path: string): boolean =>
  data.viewed.has(`${commitKey(commit)}|${path}`);

export const isRevealedIn = (data: PageData, commit: number, path?: string): boolean =>
  data.revealed.has(path === undefined ? `${commit}` : `${commit}|${path}`);

const resolvedOf = memoBy(
  ([server, local]: readonly [readonly string[], ReadonlySet<string>]) => [server, local],
  ([server, local]): ReadonlySet<string> => new Set([...server, ...local]),
);

/** The threads resolved here or on the server. */
export function useResolved(): ReadonlySet<string> {
  const local = usePageSelect((data) => data.local);
  return useReviewSelect((view) => resolvedOf([view.state.resolved, local]));
}

/** One slice of the page's own state; the component renders again only when the slice changes. */
export function usePageSelect<S>(select: (data: PageData) => S, same?: (a: S, b: S) => boolean): S {
  return useSelect(usePages().store, select, same);
}

export function usePageActions(): PageActions {
  return usePages().actions;
}

/** Reads the page when called, for handlers that must not render when it changes. */
export function usePageNow(): () => { readonly data: PageData; readonly current: number } {
  const { store, current } = usePages();
  return useMemo(() => () => ({ data: store.get(), current: current.get() }), [store, current]);
}

/**
 * The whole page state. The component renders again on every change to it, so this is for the few
 * that show many marks at once; a hunk or a card takes its slice with `usePageSelect`.
 */
export function usePage(): Page {
  const data = usePageSelect((all) => all);
  const resolved = useResolved();
  const actions = usePageActions();
  return useMemo(
    () => ({
      ...actions,
      isViewed: (commit) => isViewedIn(data, commit),
      isFileViewed: (commit, path) => isFileViewedIn(data, commit, path),
      resolved,
      pick: data.pick,
      box: data.pick === null ? null : (data.box?.kind ?? null),
      boxBody: data.pick === null ? null : (data.box?.body ?? null),
      notify: data.notify,
      indexOpen: data.indexOpen,
      isRevealed: (commit, path) => isRevealedIn(data, commit, path),
      coverageOn: data.coverageOn,
    }),
    [data, resolved, actions],
  );
}

/** The run's marks and tallies as the page shows them, or null when there are none or they are hidden. */
export function useCoverage(): PageCoverage | null {
  const data = useCoverageData();
  const on = usePageSelect((page) => page.coverageOn);
  return on ? data : null;
}

/** The page header bar's own height. Banners under it add to the chrome; see chromePx. */
export const HEADER_PX = 52;

/** The one row that stays under the chrome: a chapter's controls and its file's bar. */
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
  const ended = useReviewSelect((view) => view.ended);
  const reconnecting = useReviewSelect((view) => view.reconnecting);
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
  // The number sits in the gutter or in the kicker line by the page's width; one of the two shows.
  for (const badge of document.querySelectorAll(`#commit-${index + 1} [data-folio]`))
    flash(badge, "commit-arrive");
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
  const off = () => section.getBoundingClientRect().top - chromePx();
  if (!smooth) {
    scrollSettled(section, off);
    markArrival(index);
    return;
  }
  glideSettled(section, off, () => markArrival(index));
}

/** Centres a card, flashes it and gives it focus, so the next Tab starts there. */
export function landOn(card: HTMLElement): void {
  scrollToMiddle(card);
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
  // The file's bar sticks under the page chrome; land below it.
  scrollSettled(rows, () => rows.getBoundingClientRect().top - chromePx() - RUNNING_HEAD_PX - 12);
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
  scrollSettled(section, () => section.getBoundingClientRect().top - chromePx() + spot.offset);
}

/**
 * The last commit section whose top has passed the reading line, a third of the way down the
 * screen. A jump centres its target, so the header edge would still sit in the commit left behind.
 */
function useCurrentCommit(current: Store<number>): void {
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
      current.set(() => at);
    };
    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    const onArriving = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === "number")
        current.set(() => event.detail);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener(ARRIVING, onArriving);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener(ARRIVING, onArriving);
      cancelAnimationFrame(frame);
    };
  }, [current]);
}

function createPages(commits: () => readonly ProjectedCommit[]): Pages {
  const store = createStore<PageData>({
    viewed: loadSet("viewed"),
    local: loadSet("resolved"),
    pick: null,
    box: null,
    boxes: new Set(),
    notify:
      loadSet("prefs").has("notify") &&
      "Notification" in window &&
      Notification.permission === "granted",
    indexOpen: indexOpenAtStart(loadSet("index"), window.innerWidth),
    coverageOn: !loadSet("coverage").has("off"),
    revealed: new Set(),
    layers: [],
  });
  const set = (patch: Partial<PageData>) => store.set((data) => ({ ...data, ...patch }));
  const toggle = (key: string, on: boolean) => {
    const next = new Set(store.get().viewed);
    if (on) next.add(key);
    else next.delete(key);
    saveSet("viewed", next);
    set({ viewed: next });
  };
  const actions: PageActions = {
    setViewed: (commit, on) => {
      toggle(commitKey(commit), on);
      if (!on) {
        announce(`Commit ${commit.index + 1} marked not read.`);
        return;
      }
      const all = commits();
      const next = all.find((c) => c.index > commit.index && !isViewedIn(store.get(), c));
      announce(
        next === undefined
          ? `Read. Commit ${commit.index + 1} of ${all.length}.`
          : `Read. Next: commit ${next.index + 1} of ${all.length}.`,
      );
      if (next !== undefined) requestAnimationFrame(() => scrollToCommit(next.index));
    },
    setFileViewed: (commit, path, on) => toggle(`${commitKey(commit)}|${path}`, on),
    setLocallyResolved: (id, on) => {
      const next = new Set(store.get().local);
      if (on) next.add(id);
      else next.delete(id);
      saveSet("resolved", next);
      set({ local: next });
    },
    setPick: (pick) => set(pick === null ? { pick, box: null } : { pick }),
    setBox: (kind, body) => set({ box: kind === null ? null : { kind, body: body ?? null } }),
    setLayers: (next) =>
      store.set((data) => {
        const layers = next(data.layers);
        return layers === data.layers ? data : { ...data, layers };
      }),
    setOpenBox: (key, open) => {
      const next = new Set(store.get().boxes);
      if (open) next.add(key);
      else next.delete(key);
      set({ boxes: next });
    },
    setNotify: async (on) => {
      const granted =
        on && "Notification" in window && (await Notification.requestPermission()) === "granted";
      set({ notify: granted });
      saveSet("prefs", new Set(granted ? ["notify"] : []));
    },
    setIndexOpen: (indexOpen) => {
      set({ indexOpen });
      saveSet("index", new Set([indexOpen ? "open" : "closed"]));
    },
    reveal: (commit, path) =>
      set({ revealed: new Set([...store.get().revealed, `${commit}`, `${commit}|${path}`]) }),
    conceal: (commit, path) =>
      set({
        revealed: new Set(
          [...store.get().revealed].filter(
            (key) => key !== `${commit}` && key !== `${commit}|${path}`,
          ),
        ),
      }),
    setCoverageOn: (coverageOn) => {
      set({ coverageOn });
      saveSet("coverage", new Set(coverageOn ? [] : ["off"]));
    },
  };
  return { store, current: createStore(0), actions };
}

/**
 * Marks that live in the browser: Viewed on commits and files. A mark is keyed by the commit's
 * units and selections, so a new plan version that changes a commit clears its mark. They sit in
 * a store outside React, so a press renders only what shows the mark.
 */
export function PageProvider({ children }: { children: ReactNode }) {
  const review = useReviewNow();
  const [pages] = useState(() => createPages(() => review().state.commits));
  useCurrentCommit(pages.current);
  const { onShown } = useActions();
  // Before the page draws a save, so the pick and its box are on their rows in the same frame.
  useEffect(
    () =>
      onShown((before, after) =>
        pages.store.set((data) => {
          if (data.pick === null) return data;
          const pick = carryPick(data.pick, before, after);
          return pick === data.pick ? data : { ...data, pick };
        }),
      ),
    [onShown, pages],
  );
  return <PageContext value={pages}>{children}</PageContext>;
}
