import { CircleAlertIcon, LoaderCircleIcon, SparklesIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { commitKey } from "../lib/commit.ts";
import { useDocumentHidden } from "../lib/media.ts";
import { navigate } from "../lib/route.ts";
import { chromePx, PageProvider, scrollToCommit, usePage } from "../page.tsx";
import { useCoverageData, useReview } from "../store.tsx";
import { AskBranch, BranchSummary } from "./Branch.tsx";
import { CommitSection } from "./CommitSection.tsx";
import { BranchCoverage, CoverageToggle, StaleCoverage, useUncoveredSteps } from "./Coverage.tsx";
import { GoToProvider, useDefinitions } from "./Definition.tsx";
import { Tip, WriteButton } from "./Gate.tsx";
import { focusIndex, Index } from "./Index.tsx";
import { KeySheet } from "./KeySheet.tsx";
import { Notices, UnreadMenu } from "./Notices.tsx";
import { PageMenu } from "./PageMenu.tsx";
import { RefsProvider, WalkthroughBar } from "./Refs.tsx";
import { StackPicker } from "./StackPicker.tsx";
import { SubmitDialog } from "./SubmitDialog.tsx";

/** Keys typed into a field, or with a modifier, belong to the field or the browser. */
export function isTyping(event: KeyboardEvent): boolean {
  const target = event.target;
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest("input, textarea, select, [role=menu]") !== null)
  );
}

/** The next unresolved thread below the viewport's top, wrapping to the first. */
function nextUnresolved(): void {
  const cards = [...document.querySelectorAll<HTMLElement>("article[data-open-thread]")];
  const top = chromePx() + 60;
  const next = cards.find((card) => card.getBoundingClientRect().top > top) ?? cards[0];
  next?.scrollIntoView({ block: "center" });
}

function usePageKeys(openStack: () => void, openSheet: () => void, openSubmit: () => void) {
  const { state, ended } = useReview();
  const {
    current,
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
  const hasCoverage = useCoverageData() !== null;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.shiftKey && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        if (ended) navigate("report");
        else openSubmit();
        return;
      }
      if (event.key === "Escape" && pick !== null) {
        setPick(null);
        return;
      }
      if (isTyping(event)) return;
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
        case "u":
          nextUnresolved();
          break;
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
  ]);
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
  return (
    <div ref={ref} data-chrome className="sticky top-0 z-30">
      {children}
    </div>
  );
}

/** A small pill in the header while the server is away; the write controls say the same. */
function Reconnecting() {
  return (
    <Tip tip="Your drafts are kept. The page carries on once follow-me answers.">
      <span
        role="status"
        className="flex shrink-0 items-center gap-1.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-900 text-xs dark:text-amber-100"
      >
        <LoaderCircleIcon aria-hidden className="size-3.5 motion-safe:animate-spin" />
        <span className="max-sm:sr-only">Reconnecting…</span>
      </span>
    </Tip>
  );
}

/** Submit review, or once the review has ended, the way to its hand-off. */
function SubmitButton({ onOpen }: { onOpen: () => void }) {
  const { ended } = useReview();
  if (ended)
    return (
      <Button size="sm" onClick={() => navigate("report")}>
        Open hand-off
      </Button>
    );
  return (
    <WriteButton size="sm" tip="Finish and hand the review to your agent (⌘⇧↵)" onClick={onOpen}>
      Submit<span className="max-sm:sr-only"> review</span>
    </WriteButton>
  );
}

/**
 * Strips under the header bar, inside the sticky chrome so they push the page down instead of
 * covering it: a new plan version until the reviewer has seen it, and a failure or the end.
 */
function Banners() {
  const { error, ended, arrived, dismissArrived } = useReview();
  return (
    <>
      {arrived === null ? null : (
        <div
          role="status"
          aria-label="New plan version"
          className="flex min-h-8 items-center justify-center gap-3 border-b bg-violet-50 px-4 py-1 text-sm text-violet-950 dark:bg-violet-950 dark:text-violet-50"
        >
          <SparklesIcon
            aria-hidden
            className="size-4 shrink-0 text-violet-600 dark:text-violet-300"
          />
          <span className="min-w-0">{arrived}</span>
          <Button variant="ghost" size="xs" onClick={dismissArrived}>
            Got it
          </Button>
        </div>
      )}
      {error === null && !ended ? null : (
        <div
          role="alert"
          className="flex min-h-8 items-center justify-center gap-2 border-b bg-rose-50 px-4 py-1 text-center text-rose-900 text-sm dark:bg-rose-950 dark:text-rose-100"
        >
          <CircleAlertIcon aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0">
            {ended ? "This review has ended. Nothing more can be saved here." : error}
          </span>
        </div>
      )}
    </>
  );
}

/**
 * "feature · v2 · follow-me" in the tab, so several open reviews tell apart; while the tab is in
 * the background it leads with the count of agent words not yet seen.
 */
function useTabTitle(): void {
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
}

function Page() {
  const { state, reconnecting } = useReview();
  const { indexOpen } = usePage();
  const definitions = useDefinitions();
  const { goTo, goToPlaces, depart, departures } = definitions;
  const going = useMemo(
    () => ({ goTo, goToPlaces, depart, departures }),
    [goTo, goToPlaces, depart, departures],
  );
  useTabTitle();
  const [stackOpen, setStackOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  usePageKeys(
    () => setStackOpen(true),
    () => setSheetOpen(true),
    () => setSubmitOpen(true),
  );
  return (
    <GoToProvider value={going}>
      <RefsProvider>
        <TooltipProvider delayDuration={400}>
          <div className="min-h-screen">
            <Chrome>
              <header className="h-11 border-b bg-background/95 backdrop-blur">
                {/*
                 * The actions keep their width; the branch and the commit title truncate before they
                 * overlap them. On a phone only the picker and the actions stay: ‹3/7› Ask Submit ⋯.
                 */}
                <div className="flex h-full items-center justify-between gap-2 px-3 text-sm sm:grid sm:grid-cols-[minmax(20ch,1fr)_minmax(0,auto)_minmax(max-content,1fr)] sm:px-4">
                  <div className="flex min-w-0 items-baseline gap-1 max-sm:hidden">
                    <a
                      href="/"
                      title="All sessions"
                      className="shrink-0 rounded-sm font-semibold outline-none hover:underline focus-visible:outline-2 focus-visible:outline-[var(--focus,var(--ring))] focus-visible:outline-offset-2"
                    >
                      follow-me
                    </a>
                    <span className="flex min-w-0 items-baseline gap-1 text-muted-foreground">
                      <span aria-hidden>·</span>
                      <span className="min-w-0 truncate" title={state.anchor.branch}>
                        {state.anchor.branch}
                      </span>
                      <span className="shrink-0">→ {state.anchor.baseRef}</span>
                    </span>
                  </div>
                  <div className="flex min-w-0 items-center gap-2">
                    <StackPicker open={stackOpen} onOpenChange={setStackOpen} compact={indexOpen} />
                    {definitions.back}
                  </div>
                  <div className="flex items-center justify-end gap-1.5 sm:gap-2">
                    {reconnecting ? <Reconnecting /> : null}
                    <span className="contents max-sm:hidden">
                      <BranchCoverage />
                      <StaleCoverage />
                      <CoverageToggle />
                    </span>
                    <UnreadMenu />
                    <AskBranch />
                    <SubmitButton onOpen={() => setSubmitOpen(true)} />
                    <PageMenu />
                  </div>
                </div>
              </header>
              <Banners />
            </Chrome>
            <div className="flex">
              <Index />
              <main className="min-w-0 flex-1">
                <div className="mx-auto max-w-[1232px] px-3 sm:px-6">
                  <BranchSummary />
                  {state.commits.map((commit) => (
                    <CommitSection key={commitKey(commit)} commit={commit} />
                  ))}
                  <WalkthroughBar />
                </div>
              </main>
            </div>
            {definitions.layer}
            <Notices />
            <KeySheet open={sheetOpen} onOpenChange={setSheetOpen} />
            <SubmitDialog open={submitOpen} onOpenChange={setSubmitOpen} />
          </div>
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
