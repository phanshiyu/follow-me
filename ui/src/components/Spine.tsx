import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { describeEntry, type Marks } from "../lib/outline.ts";
import { bareTitle } from "../lib/title.ts";
import { fromPointer, scrollToCommit, useCurrent } from "../page.tsx";
import { useReview } from "../store.tsx";
import { Tip } from "./Gate.tsx";
import { useMarks } from "./Index.tsx";

/** How long the all-read cascade runs across the spine. */
const CASCADE_MS = 400;

/**
 * True for a moment after the last commit is marked read, so the spine can fill once more from
 * left to right. Never on load: only the moment it happens.
 */
function useCascade(marks: readonly Marks[]): boolean {
  const done = marks.length > 0 && marks.every((m) => m.viewed);
  const before = useRef(done);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const arrived = done && !before.current;
    before.current = done;
    if (!arrived) return undefined;
    setOn(true);
    const off = setTimeout(() => setOn(false), CASCADE_MS + 400);
    return () => clearTimeout(off);
  }, [done]);
  return on;
}

/**
 * One segment per commit: ink once read, ochre and taller where the reader is. On the title page a
 * violet dot sits above it while threads are open and an amber tick while the agent's concerns
 * wait, vermilion when one of them is a blocker. Reading a commit sweeps ink across its segment.
 */
function Segment({
  marks,
  here,
  index,
  count,
  cascade,
  tall,
}: {
  marks: Marks;
  here: boolean;
  index: number;
  count: number;
  cascade: boolean;
  /** The title page's size, with the marks; the running head's is small and bare. */
  tall: boolean;
}) {
  return (
    <span className={cn("relative flex w-full items-center", tall ? "h-5" : "h-3.5")}>
      <span
        className={cn(
          "relative w-full overflow-hidden rounded-[1px] bg-spine-track transition-[height] duration-200 group-hover/seg:bg-rule",
          here ? (tall ? "h-3" : "h-2.5") : tall ? "h-2" : "h-1.5",
        )}
      >
        <span
          data-fill
          className={cn(
            "absolute inset-0 origin-left transition-transform duration-[240ms] ease-out",
            here ? "bg-ochre" : "bg-foreground",
            marks.viewed || here ? "scale-x-100" : "scale-x-0",
            cascade && "spine-cascade",
          )}
          style={cascade ? { animationDelay: `${(index * CASCADE_MS) / count}ms` } : undefined}
        />
      </span>
      {tall ? (
        <span
          aria-hidden
          className="absolute -top-1 left-1/2 flex -translate-x-1/2 items-start gap-1"
        >
          {marks.open > 0 ? <span className="size-1 rounded-full bg-violet-ink" /> : null}
          {marks.undecided > 0 ? (
            <span
              data-concern-mark={marks.blockers > 0 ? "blocker" : "concern"}
              className={cn("h-1.5 w-0.5", marks.blockers > 0 ? "bg-vermilion" : "bg-amber-ink")}
            />
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The branch's spine in the running head: small, for the pointer; the keyboard has j, k, the
 * index and the stack menu. Each segment names its commit in a tooltip and jumps there. On a
 * phone, where a segment is too small to press, it only shows where the reader is.
 */
export function HeadSpine({ className }: { className?: string }) {
  const { state } = useReview();
  const marks = useMarks();
  const current = useCurrent();
  const cascade = useCascade(marks);
  return (
    <div
      aria-hidden
      data-spine
      className={cn(
        "flex h-6 w-full min-w-0 overflow-hidden max-sm:pointer-events-none",
        state.commits.length > 30 ? "gap-px" : "gap-0.5",
        className,
      )}
    >
      {state.commits.map((commit) => {
        const mine = marks[commit.index];
        if (mine === undefined) return null;
        return (
          <Tip
            key={commit.index}
            // Far enough down to clear the commit's title, which changes as the reader scrolls.
            offset={24}
            tip={`${commit.index + 1} · ${bareTitle(commit.message)}${mine.blockers > 0 ? " · blocker" : ""}`}
          >
            <button
              type="button"
              tabIndex={-1}
              onClick={(event) => scrollToCommit(commit.index, { smooth: fromPointer(event) })}
              className="group/seg flex flex-1 cursor-pointer items-center outline-none"
            >
              <Segment
                marks={mine}
                here={commit.index === current}
                index={commit.index}
                count={state.commits.length}
                cascade={cascade}
                tall={false}
              />
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

/**
 * The spine at full size on the title page, numbered under its segments: all of them while there
 * is room, else every fifth and the last. A list of buttons, each a way to its commit, named with
 * its marks. One commit needs no map.
 */
export function TitleSpine() {
  const { state } = useReview();
  const marks = useMarks();
  const current = useCurrent();
  const cascade = useCascade(marks);
  const total = state.commits.length;
  if (total < 2) return null;
  return (
    <ol aria-label="Commits" data-spine className={cn("flex", total > 30 ? "gap-px" : "gap-1")}>
      {state.commits.map((commit) => {
        const mine = marks[commit.index];
        if (mine === undefined) return null;
        const name = describeEntry(commit, mine);
        const here = commit.index === current;
        const kept = (commit.index + 1) % 5 === 0 || commit.index === total - 1;
        return (
          <li key={commit.index} className="@container min-w-0 flex-1">
            <Tip tip={`${commit.index + 1} · ${bareTitle(commit.message)}`}>
              <button
                type="button"
                aria-label={name}
                aria-current={here ? "location" : undefined}
                onClick={(event) => scrollToCommit(commit.index, { smooth: fromPointer(event) })}
                className="group/seg flex w-full flex-col items-center gap-1 rounded-sm pt-1 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[color:var(--focus)] focus-visible:outline-offset-2"
              >
                <Segment
                  marks={mine}
                  here={here}
                  index={commit.index}
                  count={total}
                  cascade={cascade}
                  tall
                />
                <span
                  aria-hidden
                  className={cn(
                    "font-serif text-[15px] italic leading-5 oldstyle-nums",
                    !kept && "@max-[24px]:invisible",
                    here
                      ? "text-ochre-ink"
                      : "text-muted-foreground group-hover/seg:text-foreground",
                  )}
                >
                  {commit.index + 1}
                </span>
              </button>
            </Tip>
          </li>
        );
      })}
    </ol>
  );
}
