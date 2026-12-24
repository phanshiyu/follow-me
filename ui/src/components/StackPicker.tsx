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
import { curly } from "../lib/title.ts";
import { scrollToCommit, useCurrent, usePage } from "../page.tsx";
import { usePlacements, useReview } from "../store.tsx";
import { TitleText } from "./CommitSection.tsx";
import { Tip } from "./Gate.tsx";
import { HeadSpine } from "./Spine.tsx";

/**
 * The middle of the running head: the branch's spine between Prev and Next, and under it "4 / 7 ·
 * Add a token bucket", which opens the stack menu listing every commit in full.
 */
export function StackPicker({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { state } = useReview();
  const { isViewed, resolved } = usePage();
  const current = useCurrent();
  const placements = usePlacements();
  const picked = useRef(false);
  const total = state.commits.length;
  const here = state.commits[current];
  const blocked =
    here !== undefined &&
    badgesOf(here, state.comments, state.concerns, resolved, placements).blockers > 0;
  return (
    <div className="flex w-full min-w-0 flex-col items-center">
      <div className="flex w-full max-w-[400px] items-center gap-1.5">
        <Tip tip="Previous commit (k)">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Previous commit"
            className="text-muted-foreground"
            disabled={current === 0}
            onClick={() => scrollToCommit(current - 1)}
          >
            <ChevronLeftIcon />
          </Button>
        </Tip>
        <HeadSpine className="min-w-0 flex-1" />
        <Tip tip="Next commit (j)">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Next commit"
            className="text-muted-foreground"
            disabled={current >= total - 1}
            onClick={() => scrollToCommit(current + 1)}
          >
            <ChevronRightIcon />
          </Button>
        </Tip>
      </div>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Commit ${current + 1} of ${total}${here === undefined ? "" : ` · ${titleOf(here.message)}`}${blocked ? " · blocker" : ""}`}
            className="-mt-0.5 flex h-[18px] max-w-full min-w-0 items-center gap-1 rounded-sm px-1 font-serif text-[13px] text-foreground leading-[18px] outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] aria-expanded:text-foreground"
          >
            <span className="shrink-0 text-ochre-ink italic oldstyle-nums">
              {current + 1}&thinsp;/&thinsp;{total}
            </span>
            {here === undefined ? null : (
              <span className="min-w-0 truncate text-muted-foreground max-sm:hidden">
                <span aria-hidden> · </span>
                {curly(titleOf(here.message))}
              </span>
            )}
            <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="center"
          className="max-h-[70vh] w-[min(460px,calc(100vw-24px))] p-1.5"
          // A picked commit took focus to its heading; closing must not pull it back here.
          onCloseAutoFocus={(event) => {
            if (!picked.current) return;
            picked.current = false;
            event.preventDefault();
          }}
        >
          {state.commits.map((commit) => {
            const badges = badgesOf(commit, state.comments, state.concerns, resolved, placements);
            return (
              <DropdownMenuItem
                key={commit.index}
                className={cn(
                  "items-start gap-2.5 py-1.5",
                  commit.index === current && "shadow-[inset_2px_0_0_var(--ochre)]",
                )}
                onSelect={() => {
                  picked.current = true;
                  scrollToCommit(commit.index);
                }}
              >
                <span className="w-5 shrink-0 text-right font-serif text-[15px] text-ochre-ink italic leading-5 oldstyle-nums">
                  {commit.index + 1}
                </span>
                <TitleText
                  className="flex-1 whitespace-normal font-serif text-[15px] leading-5"
                  title={titleOf(commit.message)}
                />
                <span className="flex shrink-0 items-center gap-1.5 text-xs">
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
