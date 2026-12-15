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
import { scrollToCommit, useCurrent, usePage } from "../page.tsx";
import { usePlacements, useReview } from "../store.tsx";
import { TitleText } from "./CommitSection.tsx";
import { Tip } from "./Gate.tsx";

/**
 * "Commit 3 of 8 · Guard add ▾" with Prev and Next; the menu lists every commit in full. Compact,
 * beside the open index that already names the commit, it is only "3/8".
 */
export function StackPicker({
  open,
  onOpenChange,
  compact = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact?: boolean;
}) {
  const { state } = useReview();
  const { isViewed, resolved } = usePage();
  const current = useCurrent();
  const placements = usePlacements();
  const picked = useRef(false);
  const total = state.commits.length;
  const here = state.commits[current];
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <Tip tip="Previous commit (k)">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Previous commit"
          disabled={current === 0}
          onClick={() => scrollToCommit(current - 1)}
        >
          <ChevronLeftIcon />
        </Button>
      </Tip>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Commit ${current + 1} of ${total}${here === undefined ? "" : ` · ${titleOf(here.message)}`}`}
            className="min-w-0 max-w-[300px] gap-1.5 xl:max-w-[480px]"
          >
            <span className={cn("hidden min-w-0 truncate", !compact && "min-[900px]:inline")}>
              Commit {current + 1} of {total}
              {here === undefined ? "" : ` · ${titleOf(here.message)}`}
            </span>
            <span className={cn("tabular-nums", !compact && "min-[900px]:hidden")}>
              {current + 1}/{total}
            </span>
            <ChevronDownIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="center"
          className="max-h-[70vh] w-[min(440px,calc(100vw-24px))]"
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
                className={cn("items-start gap-2", commit.index === current && "bg-muted/60")}
                onSelect={() => {
                  picked.current = true;
                  scrollToCommit(commit.index);
                }}
              >
                <span className="w-5 shrink-0 text-right text-muted-foreground tabular-nums">
                  {commit.index + 1}
                </span>
                <TitleText className="flex-1 whitespace-normal" title={titleOf(commit.message)} />
                <span className="flex shrink-0 items-center gap-1.5 text-xs">
                  {badges.open > 0 ? (
                    <span
                      title={`${badges.open} open thread${badges.open === 1 ? "" : "s"}`}
                      className={cn(
                        "rounded-full px-1.5 tabular-nums",
                        badges.waiting > 0
                          ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                          : "bg-muted",
                      )}
                    >
                      {badges.open}
                    </span>
                  ) : null}
                  {badges.undecided > 0 ? (
                    <span
                      title="Agent concerns to decide"
                      className="size-2 rounded-full bg-amber-500"
                    />
                  ) : null}
                  {isViewed(commit) ? (
                    <CheckIcon aria-label="Viewed" className="size-4 text-emerald-600" />
                  ) : null}
                </span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <Tip tip="Next commit (j)">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Next commit"
          disabled={current >= total - 1}
          onClick={() => scrollToCommit(current + 1)}
        >
          <ChevronRightIcon />
        </Button>
      </Tip>
    </div>
  );
}
