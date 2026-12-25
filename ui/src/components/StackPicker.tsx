import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { titleOf } from "../lib/commit.ts";
import { badgesOf } from "../lib/stack.ts";
import { bareTitle } from "../lib/title.ts";
import { scrollToCommit, useCurrent, usePage } from "../page.tsx";
import { usePlacements, useReview } from "../store.tsx";
import { Tip } from "./Gate.tsx";
import { HeadSpine } from "./Spine.tsx";

/**
 * The middle of the running head: the branch's spine between Prev and Next, and under it "4 / 7 ·
 * Add a token bucket", which opens the stack menu listing every commit in full. On a phone the two
 * arrows take both rows, so they can be pressed.
 */
export function StackPicker({
  open,
  onOpenChange,
  readout,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where a step through the threads landed, said here for a moment in the title's place. */
  readout: string | null;
}) {
  const { state } = useReview();
  const { isViewed, resolved } = usePage();
  const current = useCurrent();
  const placements = usePlacements();
  const picked = useRef<number | null>(null);
  const total = state.commits.length;
  const here = state.commits[current];
  const blocked =
    here !== undefined &&
    badgesOf(here, state.comments, state.concerns, resolved, placements).blockers > 0;
  // One commit has nowhere to step to and no shape to show.
  const single = total < 2;
  // Past this many, a phone has no room for segments that can be told apart.
  const crowded = total > 20;
  return (
    <div className="grid w-full min-w-0 max-w-[400px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 max-sm:max-w-none">
      {single ? null : (
        <>
          <Tip tip="Previous commit (k)">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Previous commit"
              className="col-start-1 row-start-1 text-muted-foreground max-sm:row-span-2 max-sm:size-10"
              disabled={current === 0}
              onClick={() => scrollToCommit(current - 1)}
            >
              <ChevronLeftIcon />
            </Button>
          </Tip>
          <HeadSpine className={cn("col-start-2 row-start-1", crowded && "max-sm:hidden")} />
          <Tip tip="Next commit (j)">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Next commit"
              className="col-start-3 row-start-1 text-muted-foreground max-sm:row-span-2 max-sm:size-10"
              disabled={current >= total - 1}
              onClick={() => scrollToCommit(current + 1)}
            >
              <ChevronRightIcon />
            </Button>
          </Tip>
        </>
      )}
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Commit ${current + 1} of ${total}${here === undefined ? "" : ` · ${titleOf(here.message)}`}${blocked ? " · blocker" : ""}`}
            className={cn(
              "col-span-full flex h-6 min-w-0 max-w-full items-center gap-1 justify-self-center rounded-sm px-1 font-serif text-[13px] text-foreground outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] aria-expanded:text-foreground max-sm:col-span-1 max-sm:col-start-2",
              crowded && "max-sm:row-span-2 max-sm:row-start-1",
            )}
          >
            {readout === null ? (
              <>
                <span className="shrink-0 text-ochre-ink italic oldstyle-nums">
                  {current + 1}&thinsp;/&thinsp;{total}
                </span>
                {here === undefined ? null : (
                  <span className="min-w-0 truncate text-muted-foreground max-sm:hidden">
                    <span aria-hidden> · </span>
                    {bareTitle(here.message)}
                  </span>
                )}
              </>
            ) : (
              <span className="min-w-0 truncate tabular-nums">{readout}</span>
            )}
            <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="center"
          className="max-h-[70vh] w-[min(460px,calc(100vw-24px))] p-1.5"
          // A pick is followed once the menu has closed: a jump made before that loses its focus.
          onCloseAutoFocus={(event) => {
            if (picked.current === null) return;
            event.preventDefault();
            scrollToCommit(picked.current);
            picked.current = null;
          }}
        >
          {state.commits.map((commit) => {
            const badges = badgesOf(commit, state.comments, state.concerns, resolved, placements);
            return (
              <DropdownMenuItem
                key={commit.index}
                className={cn(
                  "items-start gap-2.5 py-1.5",
                  commit.index === current && "rounded-l-none shadow-[inset_2px_0_0_var(--ochre)]",
                )}
                onSelect={() => {
                  picked.current = commit.index;
                }}
              >
                <span className="w-5 shrink-0 text-right font-serif text-[15px] text-ochre-ink italic leading-5 oldstyle-nums">
                  {commit.index + 1}
                </span>
                <span className="min-w-0 flex-1 whitespace-normal font-serif text-[15px] leading-5 [overflow-wrap:anywhere]">
                  {bareTitle(commit.message)}
                </span>
                <span className="flex h-5 shrink-0 items-center gap-1.5 text-xs">
                  {badges.open > 0 ? (
                    <span
                      title={`${badges.open} open thread${badges.open === 1 ? "" : "s"}`}
                      className={cn(
                        "font-semibold text-violet-ink tabular-nums",
                        badges.waiting > 0 && "underline decoration-violet-ink underline-offset-2",
                      )}
                    >
                      {badges.open}
                    </span>
                  ) : null}
                  {badges.blockers > 0 ? (
                    <span
                      title="A blocker to decide"
                      data-concern-mark="blocker"
                      className="size-1.5 rounded-full bg-vermilion"
                    >
                      <span className="sr-only">blocker</span>
                    </span>
                  ) : badges.undecided > 0 ? (
                    <span
                      title="Agent concerns to decide"
                      data-concern-mark="concern"
                      className="size-1.5 rounded-full bg-amber-ink"
                    />
                  ) : null}
                  {isViewed(commit) ? (
                    <CheckIcon aria-label="Read" className="size-3.5 text-add" />
                  ) : null}
                </span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
