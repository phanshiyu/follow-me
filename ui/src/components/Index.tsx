import { CheckIcon, CircleHelpIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { filesOf, sectionLabel, titleOf } from "../lib/commit.ts";
import { describeEntry, groupsOf, type Marks, progressOf, unreadByCommit } from "../lib/outline.ts";
import { badgesOf } from "../lib/stack.ts";
import { curly } from "../lib/title.ts";
import { fromPointer, scrollToCommit, useCoverage, useCurrent, usePage } from "../page.tsx";
import { useDerived, usePlacements, useReview } from "../store.tsx";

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

/**
 * The count of open threads, raised after the title like a note's numeral, in violet; underlined
 * while the agent has the last word.
 */
function OpenCount({ open, waiting }: { open: number; waiting: boolean }) {
  return (
    <sup
      aria-hidden
      className={cn(
        "ml-0.5 font-sans font-semibold text-caption text-violet-ink tabular-nums",
        waiting && "underline decoration-violet-ink underline-offset-2",
      )}
    >
      {open}
    </sup>
  );
}

const ConcernDot = ({ blocker = false }: { blocker?: boolean }) => (
  <span
    data-concern-mark={blocker ? "blocker" : "concern"}
    className={cn("inline-block size-1.5 rounded-full", blocker ? "bg-vermilion" : "bg-amber-ink")}
  />
);
const UnreadDot = ({ className }: { className?: string }) => (
  <span className={cn("size-1.5 rounded-full bg-violet-ink", className)} />
);

/** What the marks in the index mean, from the ? in its footer. */
function Legend() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="What the marks mean"
          className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[color:var(--focus,var(--ring))]"
        >
          <CircleHelpIcon aria-hidden className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-64 text-sm">
        <dl className="grid grid-cols-[2rem_1fr] items-center gap-x-2 gap-y-2">
          <dt className="flex justify-center">
            <CheckIcon aria-hidden className="size-3.5 text-add" />
          </dt>
          <dd>Read</dd>
          <dt className="flex justify-center">
            <OpenCount open={2} waiting={false} />
          </dt>
          <dd>Open threads</dd>
          <dt className="flex justify-center">
            <OpenCount open={2} waiting />
          </dt>
          <dd>The agent spoke last; your turn</dd>
          <dt className="flex justify-center">
            <UnreadDot />
          </dt>
          <dd>New from the agent</dd>
          <dt className="flex justify-center">
            <ConcernDot />
          </dt>
          <dd>Agent concerns to decide</dd>
          <dt className="flex justify-center">
            <ConcernDot blocker />
          </dt>
          <dd>A blocker among them</dd>
        </dl>
      </PopoverContent>
    </Popover>
  );
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="rounded-sm border bg-background px-1 font-mono text-caption">{children}</kbd>
  );
}

/**
 * The index: every commit under its section heading with its marks, the current one shaded with
 * its files beneath. Clicking a commit scrolls to it.
 */
function IndexPanel() {
  const { state } = useReview();
  const { units } = useDerived();
  const { setIndexOpen } = usePage();
  const current = useCurrent();
  const marks = useMarks();
  const scroller = useKeepInView(current);
  const groups = groupsOf(state.commits);
  const viewed = marks.filter((m) => m.viewed).length;
  return (
    <>
      <div className="flex h-12 shrink-0 items-end justify-between pr-3 pb-1 pl-5">
        <span className="smallcaps font-serif text-[17px] text-foreground">Contents</span>
        <button
          type="button"
          aria-label="Hide index"
          title="Hide index ([)"
          className="flex items-center gap-1 rounded-sm px-1 py-0.5 text-muted-foreground text-xs hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => setIndexOpen(false)}
        >
          <Kbd>[</Kbd> hide
        </button>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move between the buttons inside */}
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto pt-1 pb-3"
        onKeyDown={onEntryKeys}
      >
        {groups.map((group) => (
          <div key={`${group.section}-${group.commits[0]?.index}`}>
            {group.section === null ? null : (
              <h3 className="smallcaps flex items-center gap-2.5 pt-4 pr-4 pb-1 pl-5 font-normal font-serif text-entry text-muted-foreground after:h-px after:flex-1 after:bg-border">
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
                      <span className="relative w-4 shrink-0 text-right text-ochre-ink tabular-nums oldstyle-nums">
                        {commit.index + 1}
                        {mine.unread > 0 ? (
                          <UnreadDot className="absolute top-2 -left-2.5" />
                        ) : null}
                      </span>
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere] group-hover/entry:underline group-hover/entry:decoration-border group-hover/entry:underline-offset-4">
                        {curly(titleOf(commit.message))}
                        {mine.open > 0 ? (
                          <OpenCount open={mine.open} waiting={mine.waiting > 0} />
                        ) : null}
                        {mine.undecided > 0 ? (
                          <span
                            aria-hidden
                            className="ml-1.5 inline-flex -translate-y-px align-middle"
                          >
                            <ConcernDot blocker={mine.blockers > 0} />
                          </span>
                        ) : null}
                      </span>
                      {mine.viewed ? (
                        <CheckIcon aria-hidden className="mt-1 size-3.5 shrink-0 text-add" />
                      ) : null}
                    </button>
                    {here ? (
                      <ul
                        aria-label={`Files in commit ${commit.index + 1}`}
                        className="space-y-0.5 pt-0.5 pr-4 pb-2 pl-[46px] font-mono text-ui text-muted-foreground"
                      >
                        {filesOf(commit, units).map((file) => (
                          <li key={file.path} className="[overflow-wrap:anywhere]">
                            {file.path}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <div className="shrink-0 border-border border-t px-5 pt-2.5 pb-3 text-muted-foreground">
        <div
          role="progressbar"
          aria-label="Commits read"
          aria-valuemin={0}
          aria-valuemax={marks.length}
          aria-valuenow={viewed}
          className="mb-2 h-px bg-border"
        >
          <div
            className="h-px bg-foreground transition-[width] duration-300"
            style={{ width: `${marks.length === 0 ? 0 : (100 * viewed) / marks.length}%` }}
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="meta tabular-nums">{progressOf(marks)}</span>
          <Legend />
        </div>
      </div>
    </>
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
      <button
        type="button"
        aria-label="Show index"
        title="Show index ([)"
        className="mx-auto mt-2 mb-1 flex shrink-0 rounded-sm px-1 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => setIndexOpen(true)}
      >
        <Kbd>[</Kbd>
      </button>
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
                          <span aria-hidden className="absolute right-1 bottom-1 flex gap-0.5">
                            {mine !== undefined && mine.unread > 0 ? (
                              <span className="size-1.5 rounded-full bg-violet-ink" />
                            ) : null}
                            {mine !== undefined && mine.undecided > 0 ? (
                              <ConcernDot blocker={mine.blockers > 0} />
                            ) : null}
                          </span>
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
        "sticky top-[var(--chrome-h,3.25rem)] flex max-sm:hidden h-[calc(100vh-var(--chrome-h,3.25rem))] shrink-0 flex-col border-border border-r bg-background",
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
