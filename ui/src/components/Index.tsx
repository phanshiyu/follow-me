import { CheckIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { sectionLabel, titleOf } from "../lib/commit.ts";
import {
  describeEntry,
  groupsOf,
  type Marks,
  openThreadsOf,
  unreadByCommit,
  viewedOf,
} from "../lib/outline.ts";
import { badgesOf } from "../lib/stack.ts";
import { bareTitle } from "../lib/title.ts";
import { fromPointer, scrollToCommit, useCoverage, useCurrent, usePage } from "../page.tsx";
import { usePlacements, useReview } from "../store.tsx";

/** The marks of every commit, by index. */
export function useMarks(): readonly Marks[] {
  const { state, unread } = useReview();
  const { isViewed, resolved } = usePage();
  const placements = usePlacements();
  const coverage = useCoverage();
  return useMemo(() => {
    const commitOf = new Map<string, number>();
    for (const c of state.comments)
      if (c.anchor.kind !== "plan") commitOf.set(c.id, c.anchor.commit);
    for (const p of placements) if (p.commit !== null) commitOf.set(p.comment.id, p.commit);
    const unreadAt = unreadByCommit(unread, commitOf);
    return state.commits.map((commit) => {
      const badges = badgesOf(commit, state.comments, state.concerns, resolved, placements);
      const tally = coverage?.commits[commit.index];
      return {
        ...(tally === undefined ? {} : { coverage: tally }),
        viewed: isViewed(commit),
        open: badges.open,
        waiting: badges.waiting,
        unread: unreadAt.get(commit.index) ?? 0,
        undecided: badges.undecided,
        blockers: badges.blockers,
      };
    });
  }, [
    state.commits,
    state.comments,
    state.concerns,
    resolved,
    unread,
    placements,
    isViewed,
    coverage,
  ]);
}

/** The review's open threads, the one figure the title page, the end card and Submit give. */
export function useOpenThreads(marks: readonly Marks[]): number {
  const { state } = useReview();
  const { resolved } = usePage();
  const lost = usePlacements().filter((p) => p.commit === null);
  const general = state.comments.filter((c) => c.anchor.kind === "plan");
  return openThreadsOf(marks, [...general, ...lost.map((p) => p.comment)], resolved);
}

/** Up, Down, Home and End move between the index's commits; only the current one is a tab stop. */
function onEntryKeys(event: KeyboardEvent<HTMLElement>): void {
  const entries = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-entry]")];
  const at = entries.findIndex((e) => e.matches(":focus"));
  const to =
    event.key === "ArrowDown"
      ? at + 1
      : event.key === "ArrowUp"
        ? at - 1
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? entries.length - 1
            : null;
  if (to === null || at < 0) return;
  event.preventDefault();
  entries[Math.max(0, Math.min(entries.length - 1, to))]?.focus();
}

/** Keeps the current commit's entry inside the index's own scroll, without moving the page. */
function useKeepInView(current: number) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scroller.current;
    const entry = box?.querySelector<HTMLElement>(`[data-entry="${current}"]`);
    if (box === null || box === undefined || entry === null || entry === undefined) return;
    const top = entry.offsetTop - box.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + entry.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = top + entry.offsetHeight - box.clientHeight;
  }, [current]);
  return scroller;
}

/** The threads waiting on the reviewer, raised after the title like a note's numeral, in violet. */
function WaitingCount({ waiting }: { waiting: number }) {
  return (
    <sup
      aria-hidden
      data-waiting
      className="ml-0.5 font-sans font-semibold text-caption text-violet-ink tabular-nums"
    >
      {waiting}
    </sup>
  );
}

const ConcernDot = ({ blocker, className }: { blocker: boolean; className?: string }) => (
  <span
    data-concern-mark={blocker ? "blocker" : "concern"}
    className={cn(
      "inline-block size-1.5 rounded-full",
      blocker ? "bg-vermilion" : "bg-amber-ink",
      className,
    )}
  />
);

/**
 * An entry's title with its marks after it. The marks stay with the last word, so a dot never
 * wraps to a line of its own.
 */
function EntryTitle({ title, marks }: { title: string; marks: Marks }) {
  if (marks.waiting === 0 && marks.undecided === 0) return title;
  const cut = title.lastIndexOf(" ") + 1;
  // A very long last word must still be free to break.
  const at = title.length - cut > 16 ? title.length : cut;
  return (
    <>
      {title.slice(0, at)}
      <span className="whitespace-nowrap">
        {title.slice(at)}
        {marks.waiting > 0 ? <WaitingCount waiting={marks.waiting} /> : null}
        {marks.undecided > 0 ? (
          <span aria-hidden className="ml-1.5 inline-flex -translate-y-px align-middle">
            <ConcernDot blocker={marks.blockers > 0} />
          </span>
        ) : null}
      </span>
    </>
  );
}

/**
 * The index: every commit under its section heading, marked with the threads waiting on the
 * reviewer and the concerns to decide, the current one with a bar. Clicking a commit scrolls to it.
 */
function IndexPanel() {
  const { state } = useReview();
  const { setIndexOpen } = usePage();
  const current = useCurrent();
  const marks = useMarks();
  const scroller = useKeepInView(current);
  const groups = groupsOf(state.commits);
  const viewed = marks.filter((m) => m.viewed).length;
  return (
    <>
      <div className="flex h-12 shrink-0 items-center justify-between pt-2 pr-2 pl-5">
        <span className="smallcaps font-serif text-[17px] text-foreground">Contents</span>
        <IndexToggle label="Hide index" onClick={() => setIndexOpen(false)}>
          <PanelLeftCloseIcon aria-hidden />
        </IndexToggle>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move between the buttons inside */}
      <div
        ref={scroller}
        className="scroll-fade-y min-h-0 flex-1 overflow-y-auto pt-1 pb-3"
        onKeyDown={onEntryKeys}
      >
        {groups.map((group) => (
          <div key={`${group.section}-${group.commits[0]?.index}`}>
            {group.section === null ? null : (
              <h3 className="smallcaps pt-5 pr-4 pb-1 pl-5 font-normal font-serif text-muted-foreground text-ui">
                {sectionLabel(group.section)}
              </h3>
            )}
            <ul>
              {group.commits.map((commit) => {
                const mine = marks[commit.index] ?? {
                  viewed: false,
                  open: 0,
                  waiting: 0,
                  unread: 0,
                  undecided: 0,
                  blockers: 0,
                };
                const here = commit.index === current;
                return (
                  <li key={commit.index}>
                    <button
                      type="button"
                      data-entry={commit.index}
                      tabIndex={here ? 0 : -1}
                      aria-current={here ? "location" : undefined}
                      aria-label={describeEntry(commit, mine)}
                      title={titleOf(commit.message)}
                      onClick={(event) =>
                        scrollToCommit(commit.index, { smooth: fromPointer(event) })
                      }
                      className={cn(
                        "group/entry flex w-full items-start gap-2.5 py-[5px] pr-4 pl-5 text-left font-serif text-entry outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]",
                        here
                          ? "text-foreground shadow-[inset_2px_0_0_var(--ochre)]"
                          : mine.viewed
                            ? "text-muted-foreground hover:text-foreground"
                            : "text-foreground/90 hover:text-foreground",
                      )}
                    >
                      <span className="w-5 shrink-0 text-right text-ochre-ink tabular-nums oldstyle-nums">
                        {commit.index + 1}
                      </span>
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere] group-hover/entry:underline group-hover/entry:decoration-border group-hover/entry:underline-offset-4">
                        <EntryTitle title={bareTitle(commit.message)} marks={mine} />
                      </span>
                      {mine.viewed ? (
                        <CheckIcon aria-hidden className="mt-1 size-3.5 shrink-0 text-add" />
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {/* The foot's top edge is the track of how far the reading has come. */}
      <div className="shrink-0 text-muted-foreground">
        <div
          role="progressbar"
          aria-label="Commits read"
          aria-valuemin={0}
          aria-valuemax={marks.length}
          aria-valuenow={viewed}
          className="h-px bg-border"
        >
          <div
            className="h-px bg-foreground transition-[width] duration-300"
            style={{ width: `${marks.length === 0 ? 0 : (100 * viewed) / marks.length}%` }}
          />
        </div>
        <p className="meta px-5 py-3 tabular-nums">{viewedOf(marks)}</p>
      </div>
    </>
  );
}

/** The one button that shows or hides the index, at either of its sizes. */
function IndexToggle({
  label,
  className,
  onClick,
  children,
}: {
  label: string;
  className?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={`${label} ([)`}
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] [&_svg]:size-4",
        className,
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** The collapsed index: a rail of numbers with the same marks, named in full by a tooltip. */
function IndexRail() {
  const { state } = useReview();
  const { setIndexOpen } = usePage();
  const current = useCurrent();
  const marks = useMarks();
  const scroller = useKeepInView(current);
  const groups = groupsOf(state.commits);
  return (
    <TooltipProvider delayDuration={150}>
      <IndexToggle
        label="Show index"
        className="mx-auto mt-2 mb-1"
        onClick={() => setIndexOpen(true)}
      >
        <PanelLeftOpenIcon aria-hidden />
      </IndexToggle>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move between the buttons inside */}
      <div
        ref={scroller}
        className="no-scrollbar min-h-0 flex-1 overflow-y-auto pb-2"
        onKeyDown={onEntryKeys}
      >
        {groups.map((group, g) => (
          <div key={`${group.section}-${group.commits[0]?.index}`}>
            {g > 0 && group.section !== null ? (
              <hr aria-hidden className="mx-auto my-1.5 w-4 border-border" />
            ) : null}
            <ul>
              {group.commits.map((commit) => {
                const mine = marks[commit.index];
                const here = commit.index === current;
                const name =
                  mine === undefined ? `${commit.index + 1}` : describeEntry(commit, mine);
                return (
                  <li key={commit.index}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          data-entry={commit.index}
                          tabIndex={here ? 0 : -1}
                          aria-current={here ? "location" : undefined}
                          aria-label={name}
                          onClick={(event) =>
                            scrollToCommit(commit.index, { smooth: fromPointer(event) })
                          }
                          className={cn(
                            "relative flex h-7 w-full items-center justify-center font-serif text-entry text-muted-foreground italic oldstyle-nums outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]",
                            here && "text-ochre-ink shadow-[inset_2px_0_0_var(--ochre)]",
                          )}
                        >
                          {commit.index + 1}
                          {mine?.viewed ? (
                            <CheckIcon
                              aria-hidden
                              className="absolute top-0.5 right-1 size-2.5 text-add"
                            />
                          ) : null}
                          {/* Level with the number: threads to its left, concerns to its right. */}
                          {mine !== undefined && mine.waiting > 0 ? (
                            <span
                              aria-hidden
                              data-waiting
                              className="absolute top-1/2 left-1.5 size-1.5 -translate-y-1/2 rounded-full bg-violet-ink"
                            />
                          ) : null}
                          {mine !== undefined && mine.undecided > 0 ? (
                            <span
                              aria-hidden
                              className="absolute top-1/2 right-1.5 flex -translate-y-1/2"
                            >
                              <ConcernDot blocker={mine.blockers > 0} />
                            </span>
                          ) : null}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="right" sideOffset={6}>
                        {name}
                      </TooltipContent>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </TooltipProvider>
  );
}

/** The index column, sticky under the page header, 240px open or a 40px rail. */
export function Index() {
  const { indexOpen } = usePage();
  return (
    <nav
      aria-label="Index"
      className={cn(
        // On a phone the stack menu in the header is the navigator, and the code needs the width.
        "sticky top-[calc(var(--chrome-h,3.25rem)+var(--over-h,0px))] flex max-sm:hidden h-[calc(100vh-var(--chrome-h,3.25rem)-var(--over-h,0px))] shrink-0 flex-col border-border border-r bg-background",
        indexOpen ? "w-[264px]" : "w-11",
      )}
    >
      {indexOpen ? <IndexPanel /> : <IndexRail />}
    </nav>
  );
}

/** Focuses the current commit in the index, for `s` while the stack menu is hidden. */
export function focusIndex(): void {
  document
    .querySelector<HTMLElement>('nav[aria-label="Index"] [data-entry][aria-current]')
    ?.focus();
}
