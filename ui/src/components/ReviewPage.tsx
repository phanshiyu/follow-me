import { CheckIcon, CircleAlertIcon, LoaderCircleIcon } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { announce } from "../lib/announce.ts";
import { stableKeys } from "../lib/commit.ts";
import { flash } from "../lib/jump.ts";
import { useDocumentHidden } from "../lib/media.ts";
import { saveHintSeen, useHintSeen, useSingleKeys } from "../lib/prefs.ts";
import { navigate } from "../lib/route.ts";
import {
  chromePx,
  landOn,
  PageProvider,
  scrollToCommit,
  useCurrent,
  usePage,
  usePageSelect,
} from "../page.tsx";
import { useAgent, useCoverageData, useReview, useReviewSelect } from "../store.tsx";
import { BranchSummary } from "./Branch.tsx";
import { ChecksPill } from "./Checks.tsx";
import { CommandPalette } from "./CommandPalette.tsx";
import { CommitButton, CommitDialog } from "./Commit.tsx";
import { CommitSection } from "./CommitSection.tsx";
import { useUncoveredSteps } from "./Coverage.tsx";
import { GoToProvider, useDefinitions } from "./Definition.tsx";
import { DraftDock, DraftPill, UncommittedNames } from "./Draft.tsx";
import { useDrawPick } from "./Drawings.tsx";
import { Finish } from "./Finish.tsx";
import { Tip, WriteButton } from "./Gate.tsx";
import { focusIndex, Index, useMarks } from "./Index.tsx";
import { KeySheet } from "./KeySheet.tsx";
import { MarginMode, useMarginOn } from "./Margin.tsx";
import { LostMessages, MessageLayers, useStepMessage } from "./Message.tsx";
import { NewsBar } from "./NewsBar.tsx";
import { Notices, UnreadMenu } from "./Notices.tsx";
import { useOverlay } from "./overlay.ts";
import { PageMenu } from "./PageMenu.tsx";
import { RefsProvider, WalkthroughBar } from "./Refs.tsx";
import { StackPicker } from "./StackPicker.tsx";
import { SUBMIT_KEYS, SubmitDialog } from "./SubmitDialog.tsx";
import { EntranceProvider } from "./Thread.tsx";

/** Keys typed into a field, or with a modifier, belong to the field or the browser. */
export function isTyping(event: KeyboardEvent): boolean {
  const target = event.target;
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest("input, textarea, select, [role=menu]") !== null)
  );
}

/** The thread card u or U last landed on, so the next step counts from it. */
let lastThread: HTMLElement | null = null;

/**
 * u and U: the next or previous unresolved thread, wrapping around, counted from the card the last
 * step landed on while it is still on screen, else from the middle of the viewport. The card is
 * centred and takes focus; the answer is "Thread 2 of 3", or null when there are none.
 */
function stepThread(dir: 1 | -1): string | null {
  const cards = [...document.querySelectorAll<HTMLElement>("article[data-open-thread]")];
  if (cards.length === 0) return null;
  const mid = window.innerHeight / 2;
  const centre = (card: HTMLElement) => {
    const box = card.getBoundingClientRect();
    return (box.top + box.bottom) / 2;
  };
  const shown = (card: HTMLElement) => {
    const box = card.getBoundingClientRect();
    return box.bottom > chromePx() && box.top < window.innerHeight;
  };
  const from = lastThread === null || !shown(lastThread) ? -1 : cards.indexOf(lastThread);
  let at: number;
  if (from >= 0) at = (from + dir + cards.length) % cards.length;
  else if (dir === 1)
    at = Math.max(
      0,
      cards.findIndex((card) => centre(card) > mid + 1),
    );
  else {
    const above = cards.findLastIndex((card) => centre(card) < mid - 1);
    at = above < 0 ? cards.length - 1 : above;
  }
  const card = cards[at];
  if (card === undefined) return null;
  landOn(card);
  lastThread = card;
  // Concerns are counted apart from threads, as the title page and the submit dialog count them.
  const isConcern = (c: HTMLElement) => c.getAttribute("aria-label") === "Agent concern";
  const alike = cards.filter((c) => isConcern(c) === isConcern(card));
  return `${isConcern(card) ? "Concern" : "Thread"} ${alike.indexOf(card) + 1} of ${alike.length}`;
}

/**
 * The page's keys. A component that draws nothing, so what it has to read renders only itself.
 */
function PageKeys({
  openStack,
  openSheet,
  openSubmit,
  openPalette,
  say,
}: {
  openStack: () => void;
  openSheet: () => void;
  openSubmit: () => void;
  openPalette: () => void;
  say: (text: string) => void;
}) {
  const { state, ended } = useReview();
  const singleKeys = useSingleKeys();
  const current = useCurrent();
  const {
    isViewed,
    setViewed,
    pick,
    setPick,
    setBox,
    indexOpen,
    setIndexOpen,
    coverageOn,
    setCoverageOn,
  } = usePage();
  const stepUncovered = useUncoveredSteps();
  const drawPick = useDrawPick();
  const stepMessage = useStepMessage();
  const hasCoverage = useCoverageData() !== null;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.shiftKey && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        if (ended) navigate("report");
        else openSubmit();
        return;
      }
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        openPalette();
        return;
      }
      if (event.key === "Escape" && pick !== null) {
        setPick(null);
        return;
      }
      if (isTyping(event)) return;
      // With single-key shortcuts off (WCAG 2.1.4), only Escape and the modified keys above act.
      if (!singleKeys) return;
      // A dialog is over the page: nothing behind it may change.
      if (
        /^[erzZ]$/.test(event.key) &&
        document.querySelector('[role="dialog"][data-state="open"]') !== null
      )
        return;
      const last = state.commits.length - 1;
      const here = state.commits[current];
      switch (event.key) {
        case "j":
        case "c":
          scrollToCommit(Math.min(last, current + 1));
          break;
        case "k":
          scrollToCommit(Math.max(0, current - 1));
          break;
        case "x":
        case "X":
          stepUncovered(event.key === "x" ? 1 : -1);
          break;
        case "g":
          if (!hasCoverage) return;
          setCoverageOn(!coverageOn);
          break;
        case "n": {
          const next = state.commits.find((c) => c.index > current && !isViewed(c));
          if (next !== undefined) scrollToCommit(next.index);
          break;
        }
        case "v":
          if (here !== undefined) setViewed(here, !isViewed(here));
          break;
        case "e":
        case "r": {
          // The commit's own button, so the key does exactly what the press does.
          const action = event.key === "e" ? "edit" : "rewrite";
          const button = document.querySelector<HTMLElement>(
            `[data-commit="${current}"] [data-message-action="${action}"]`,
          );
          if (button === null || event.repeat) return;
          button.click();
          break;
        }
        case "z":
        case "Z":
          if (event.repeat || !stepMessage(event.key === "z" ? "undo" : "redo")) return;
          break;
        case "s":
          // On a phone the index is hidden, so the stack menu is the way to the list.
          if (indexOpen && window.matchMedia("(min-width: 640px)").matches) focusIndex();
          else openStack();
          break;
        case "[":
          setIndexOpen(!indexOpen);
          break;
        case "f":
        case "a":
          if (pick === null) return;
          setBox(event.key === "f" ? "flag" : "ask");
          break;
        case "d":
          // One press posts at once, so a held key must not ask again.
          if (drawPick === null || event.repeat) return;
          drawPick();
          break;
        case "u":
        case "U": {
          const where = stepThread(event.key === "u" ? 1 : -1);
          say(where ?? "No open threads");
          break;
        }
        case "?":
          openSheet();
          break;
        default:
          return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    state.commits,
    current,
    isViewed,
    setViewed,
    openStack,
    openSheet,
    openSubmit,
    pick,
    setPick,
    setBox,
    indexOpen,
    setIndexOpen,
    stepUncovered,
    coverageOn,
    setCoverageOn,
    hasCoverage,
    ended,
    say,
    singleKeys,
    openPalette,
    drawPick,
    stepMessage,
  ]);
  return null;
}

/**
 * The sticky top of the page: the header bar and any banner under it. Its height goes into
 * --chrome-h, which the commit headers and the index stick below, so a banner never covers them.
 */
function Chrome({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const chrome = ref.current;
    if (chrome === null) return;
    const root = document.documentElement;
    const measure = () =>
      root.style.setProperty("--chrome-h", `${chrome.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(chrome);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--chrome-h");
    };
  }, []);
  // The running head gains its hairline once the page has scrolled under it.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <div
      ref={ref}
      data-chrome
      data-scrolled={scrolled ? "" : undefined}
      className="sticky top-0 z-30"
    >
      {children}
    </div>
  );
}

/**
 * Whether the agent is listening right now: a violet dot while it waits on follow-me, the word
 * "away" while it does not. Narrower pages keep the dot only. Nothing when the server does not say.
 */
function AgentPill() {
  const agent = useAgent();
  if (agent === null) return null;
  const { listening } = agent;
  return (
    <Tip
      tip={
        listening
          ? "Your agent is waiting on follow-me, so it sees questions and flags the moment you send them."
          : agent.rested
            ? "Your agent stopped listening after a long quiet spell. Ask it to listen again."
            : "Your agent isn't running follow-me right now. What you send waits until it does."
      }
    >
      <span
        role="status"
        className={cn(
          "meta flex shrink-0 items-center gap-1.5 px-1 text-muted-foreground",
          !listening && "max-lg:hidden",
        )}
      >
        {listening ? (
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-violet-ink motion-safe:animate-pulse"
          />
        ) : null}
        <span className="max-lg:sr-only">
          <span className="sr-only">Agent </span>
          <span className={cn(listening && "text-violet-ink")}>
            {listening ? "listening" : "away"}
          </span>
        </span>
      </span>
    </Tip>
  );
}

/** Submit review, or once the review has ended, the way to its hand-off. */
function SubmitButton({ onOpen }: { onOpen: () => void }) {
  const { ended } = useReview();
  if (ended)
    return (
      <Button
        size="sm"
        className="h-[30px] rounded-[4px] px-3 text-ui"
        onClick={() => navigate("report")}
      >
        Open hand-off
      </Button>
    );
  return (
    <WriteButton
      data-submit
      size="sm"
      // While the server is away it keeps its colour; the strip under the header says why.
      className="h-[30px] rounded-[4px] px-3 text-ui aria-disabled:opacity-100"
      tip={`Finish and hand the review to your agent (${SUBMIT_KEYS})`}
      onClick={onOpen}
    >
      Submit<span className="max-sm:sr-only"> review</span>
    </WriteButton>
  );
}

/**
 * Strips under the header bar, inside the sticky chrome so they push the page down instead of
 * covering it: a new plan version until the reviewer has seen it, and a failure or the end.
 */
function Banners({ onCommit }: { onCommit: () => void }) {
  const { error, ended, reconnecting, upgraded } = useReview();
  const away = useRef<HTMLDivElement>(null);
  useOverlay(away, reconnecting && !ended);
  return (
    <>
      <NewsBar onCommit={onCommit} />
      {upgraded && !ended ? (
        <section
          aria-label="follow-me was updated"
          className="banner-in flex min-h-8 items-center justify-center gap-3 border-border border-b bg-background px-4 py-1 text-ui"
        >
          <span className="min-w-0 font-serif text-[15px] italic">
            follow-me was updated. Reload to get the new page; what you typed is kept.
          </span>
          <Button variant="outline" size="xs" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </section>
      ) : null}
      {error === null && !ended ? null : (
        <div
          role="alert"
          className="banner-in flex min-h-8 items-center justify-center gap-2 border-border border-b bg-background px-4 py-1 text-center text-ui"
        >
          {ended ? (
            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-vermilion" />
          )}
          <span className="min-w-0 font-serif text-[15px] italic">
            {ended ? "This review has ended. Nothing more can be saved here." : error}
          </span>
        </div>
      )}
      {/* The server closes the stream once the review ends; that is not a reconnect. It lies over
          the page instead of pushing it down, so a blink of the server moves nothing. */}
      {reconnecting && !ended ? (
        <div
          ref={away}
          role="status"
          className="banner-in absolute inset-x-0 top-full flex min-h-8 items-center justify-center gap-2 border-border border-b bg-background px-4 py-1 text-center text-ui"
        >
          <LoaderCircleIcon
            aria-hidden
            className="size-3.5 shrink-0 text-amber-ink motion-safe:animate-spin"
          />
          <span className="min-w-0 font-serif text-[15px] italic">
            Reconnecting… Your drafts are kept, and can be sent once follow-me answers.
          </span>
        </div>
      ) : null}
    </>
  );
}

/** Whether the title page's heading, which names the branch, is still below the header. */
function useTitleInView(): boolean {
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const title = document.querySelector('[aria-label="Branch"] h1');
    if (title === null) return;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry?.isIntersecting ?? true),
      { rootMargin: "-52px 0px 0px 0px" },
    );
    observer.observe(title);
    return () => observer.disconnect();
  }, []);
  return inView;
}

/** The branch and its base, once the title page that names them has scrolled away. */
function BranchName() {
  const anchor = useReviewSelect((view) => view.state.anchor);
  const titleInView = useTitleInView();
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1 font-mono text-[13px] text-muted-foreground max-lg:hidden",
        titleInView && "invisible",
      )}
    >
      <span className="min-w-0 truncate" title={anchor.branch}>
        {anchor.branch}
      </span>
      <span className="shrink-0">→ {anchor.baseRef}</span>
    </span>
  );
}

/**
 * "feature · v2 · follow-me" in the tab, so several open reviews tell apart; while the tab is in
 * the background it leads with the count of agent words not yet seen, and the icon gets a dot.
 */
function TabTitle() {
  const { state, unread } = useReview();
  const hidden = useDocumentHidden();
  const base = `${state.anchor.branch} · v${state.version} · follow-me`;
  const count = hidden ? unread.length : 0;
  useEffect(() => {
    const before = document.title;
    document.title = count > 0 ? `(${count}) ${base}` : base;
    return () => {
      document.title = before;
    };
  }, [base, count]);
  useEffect(() => {
    for (const icon of document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'))
      icon.href = count > 0 ? "/favicon-unread.svg" : "/favicon.svg";
  }, [count]);
  return null;
}

/** How long "Thread 2 of 3" stays on screen after a step. */
const READOUT_MS = 1600;

/** A short line that says where a step landed, shown for a moment and read out. */
function useReadout(): [string | null, (text: string) => void] {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const say = useCallback((next: string) => {
    setText(next);
    announce(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setText(null), READOUT_MS);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [text, say];
}

/** Whether a mouse button or finger is down anywhere on the page. */
function usePointerPressed(): boolean {
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    const down = () => setPressed(true);
    const up = () => setPressed(false);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, []);
  return pressed;
}

/** Once, above the first commit: how to start talking to the agent. Gone after the first pick. */
function FirstRunHint() {
  const pick = usePageSelect((data) => data.pick);
  const seen = useHintSeen();
  const singleKeys = useSingleKeys();
  const pressed = usePointerPressed();
  const ended = useReviewSelect((view) => view.ended);
  useEffect(() => {
    // Not mid-drag: the hint leaving would pull the rows up under the pointer.
    if (pick !== null && !seen && !pressed) saveHintSeen();
  }, [pick, seen, pressed]);
  if (seen) return null;
  return (
    <aside
      aria-label="Getting started"
      // It keeps its room once the review has ended, when there is nothing left to do with it.
      className={cn(
        "mb-10 max-w-[680px] font-serif text-[15px] text-muted-foreground italic",
        ended && "invisible",
      )}
    >
      Click a line number or select code to ask or flag.{" "}
      {singleKeys ? (
        <>
          Press <Kbd>?</Kbd> for every key.
        </>
      ) : (
        "Every key is listed in the ⋯ menu."
      )}{" "}
      <Button variant="text" size="xs" className="not-italic font-sans" onClick={saveHintSeen}>
        Got it
      </Button>
    </aside>
  );
}

/** The first Tab stop: past the header and the overview, straight to the first commit. */
function SkipLink() {
  return (
    <button
      type="button"
      onClick={() => scrollToCommit(0)}
      className="fixed top-2 left-2 z-50 -translate-y-16 rounded-[4px] border border-border bg-popover px-3 py-2 font-medium text-sm outline-none focus:translate-y-0 focus:shadow-sheet focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[color:var(--focus,var(--ring))] focus-visible:outline-offset-2"
    >
      Skip to the first commit
    </button>
  );
}

/** The moment the last commit is marked Viewed, Submit pulses once to say what comes next. */
function AllViewedCue() {
  const marks = useMarks();
  const done = marks.length > 0 && marks.every((m) => m.viewed);
  const before = useRef(done);
  useEffect(() => {
    if (done && !before.current) {
      const submit = document.querySelector("[data-submit]");
      if (submit !== null) flash(submit, "submit-pulse");
      announce(`All ${marks.length} commits read. Submit when you're ready.`);
    }
    before.current = done;
  }, [done, marks.length]);
  return null;
}

function Page() {
  // Only what the frame itself shows, so a press renders the parts that changed and not the page.
  const commits = useReviewSelect((view) => view.state.commits);
  const keys = useMemo(() => stableKeys(commits), [commits]);
  const marginOn = useMarginOn();
  const definitions = useDefinitions();
  const { goTo, goToPlaces, depart, departures } = definitions;
  const going = useMemo(
    () => ({ goTo, goToPlaces, depart, departures }),
    [goTo, goToPlaces, depart, departures],
  );
  const [stackOpen, setStackOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [commitOpen, setCommitOpen] = useState(false);
  const openCommit = useCallback(() => setCommitOpen(true), []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openSubmit = useCallback(() => setSubmitOpen(true), []);
  const openSheet = useCallback(() => setSheetOpen(true), []);
  const [readout, say] = useReadout();
  const openStack = useCallback(() => setStackOpen(true), []);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  return (
    <GoToProvider value={going}>
      <RefsProvider>
        <TooltipProvider delayDuration={400}>
          <EntranceProvider>
            <div className="min-h-screen">
              <TabTitle />
              <AllViewedCue />
              <PageKeys
                openStack={openStack}
                openSheet={openSheet}
                openSubmit={openSubmit}
                openPalette={openPalette}
                say={say}
              />
              <SkipLink />
              <Chrome>
                <header
                  data-head
                  className="h-[52px] border-transparent border-b bg-background transition-[border-color] duration-200 in-data-scrolled:border-border"
                >
                  {/*
                   * The actions keep their width; the branch and the commit title truncate before they
                   * overlap them. On a phone the spine and the actions stay: ‹ ▬▬▬ › Submit ⋯.
                   */}
                  <div className="flex h-full items-center justify-between gap-2 px-3 sm:grid sm:grid-cols-[minmax(12ch,1fr)_minmax(180px,400px)_minmax(max-content,1fr)] sm:gap-4 sm:px-5">
                    <div className="flex min-w-0 items-center gap-2.5 max-sm:hidden">
                      <a
                        href="/"
                        title="All sessions"
                        className="shrink-0 rounded-sm font-serif text-lede text-foreground italic leading-none tracking-[-0.01em] outline-none hover:text-ochre-ink focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[color:var(--focus,var(--ring))] focus-visible:outline-offset-2"
                      >
                        follow-me
                      </a>
                      {/* Back takes the branch's place, so the spine stays where the pointer is. */}
                      {definitions.back ?? <BranchName />}
                    </div>
                    <div className="flex min-w-0 flex-1 items-center justify-center">
                      <StackPicker open={stackOpen} onOpenChange={setStackOpen} readout={readout} />
                    </div>
                    <div className="flex items-center justify-end gap-1 sm:gap-2">
                      {definitions.back === null ? null : (
                        <span className="sm:hidden">{definitions.back}</span>
                      )}
                      <DraftPill />
                      <CommitButton onOpen={openCommit} />
                      <AgentPill />
                      <ChecksPill />
                      <UnreadMenu />
                      <SubmitButton onOpen={() => setSubmitOpen(true)} />
                      <PageMenu onKeys={() => setSheetOpen(true)} />
                    </div>
                  </div>
                </header>
                <Banners onCommit={openCommit} />
              </Chrome>
              <div className="flex">
                <Index />
                <main className="min-w-0 flex-1" data-margin={marginOn ? "on" : undefined}>
                  {/* A left gutter wide enough for each chapter's hanging numeral once there is room. */}
                  <div
                    className={cn(
                      "relative mx-auto pr-[var(--page-pr)] pl-[var(--page-pl)] [--page-pl:0.75rem] [--page-pr:0.75rem] sm:[--page-pl:1.5rem] sm:[--page-pr:1.5rem] folio:[--page-pl:5.25rem]",
                      marginOn ? "max-w-[1360px]" : "max-w-[1100px]",
                    )}
                  >
                    <MarginMode on={marginOn}>
                      <BranchSummary />
                      <LostMessages />
                      <FirstRunHint />
                      {commits.map((commit, i) => (
                        <CommitSection key={keys[i]} commit={commit} />
                      ))}
                      <UncommittedNames />
                    </MarginMode>
                    <MessageLayers />
                    <Finish onSubmit={() => setSubmitOpen(true)} />
                    <WalkthroughBar />
                  </div>
                </main>
              </div>
              <DraftDock />
              {definitions.layer}
              <Notices />
              <KeySheet open={sheetOpen} onOpenChange={setSheetOpen} />
              <SubmitDialog open={submitOpen} onOpenChange={setSubmitOpen} onCommit={openCommit} />
              <CommitDialog open={commitOpen} onOpenChange={setCommitOpen} />
              <CommandPalette
                open={paletteOpen}
                onOpenChange={setPaletteOpen}
                onSubmit={openSubmit}
                onKeys={openSheet}
              />
            </div>
          </EntranceProvider>
        </TooltipProvider>
      </RefsProvider>
    </GoToProvider>
  );
}

export function ReviewPage() {
  return (
    <PageProvider>
      <Page />
    </PageProvider>
  );
}
