import { ArrowDownIcon, CheckIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { answeredCount } from "../lib/answers.ts";
import { api } from "../lib/api.ts";
import { composeComment, type Draft } from "../lib/compose.ts";
import { flash, jumpToThread } from "../lib/jump.ts";
import { useMedia } from "../lib/media.ts";
import {
  answersLine,
  continueAt,
  describeEntry,
  firstAnswered,
  type Marks,
  viewedOf,
} from "../lib/outline.ts";
import { commitStats } from "../lib/rows.ts";
import { fromPointer, scrollToCommit, useCurrent } from "../page.tsx";
import { useAnswers, useDerived, usePlacements, useReview } from "../store.tsx";
import { AnswerCard } from "./Cards.tsx";
import { CarriedCard } from "./Carried.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { Tip, WriteButton } from "./Gate.tsx";
import { boxActions } from "./Hunk.tsx";
import { useMarks } from "./Index.tsx";
import { ThreadCard } from "./Thread.tsx";

function usePostOnBranch() {
  const { run } = useReview();
  return (draft: Draft) =>
    run(() =>
      api.comment(composeComment({ kind: "plan" }, { commitMessage: "", path: null }, draft)),
    );
}

/** "Ask about the branch": a question or flag on no line in particular, from the header. */
export function AskBranch() {
  const [open, setOpen] = useState(false);
  const post = usePostOnBranch();
  // Below 1280px the button is only its icon, so a tooltip names it.
  const wide = useMedia("(min-width: 1280px)");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <WriteButton variant="outline" size="sm" tip={wide ? null : "Ask about the branch"}>
          <MessageCircleQuestionIcon aria-hidden />
          <span className="max-xl:sr-only">Ask about the branch</span>
        </WriteButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[420px] p-0">
        <CommentBox
          className="border-0 shadow-none"
          kind="ask"
          label="About the whole branch"
          draftKey="branch"
          onCancel={() => setOpen(false)}
          actions={boxActions(post)}
        />
      </PopoverContent>
    </Popover>
  );
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Takes the reviewer to the first earlier question the new version answered. */
function toFirstAnswer(id: string | null): void {
  if (id !== null && jumpToThread(id)) return;
  // An answer that is not a live thread sits on its own card.
  const card = document.querySelector<HTMLElement>('[aria-label="Answer to your question"]');
  if (card === null) return;
  card.scrollIntoView({ block: "center" });
  flash(card);
}

/**
 * One bar per commit: filled once viewed, a dot over it while threads are open, an amber tick while
 * the agent's concerns wait. Each is a way to its commit.
 */
function Progress({ marks }: { marks: readonly Marks[] }) {
  const { state } = useReview();
  const current = useCurrent();
  return (
    <ol aria-label="Commits" className="flex gap-1">
      {state.commits.map((commit) => {
        const mine = marks[commit.index];
        if (mine === undefined) return null;
        const name = describeEntry(commit, mine);
        return (
          <li key={commit.index} className="min-w-0 flex-1">
            <Tip tip={name}>
              <button
                type="button"
                aria-label={name}
                aria-current={commit.index === current ? "location" : undefined}
                onClick={(event) => scrollToCommit(commit.index, { smooth: fromPointer(event) })}
                className="group relative flex h-6 w-full items-center rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[color:var(--focus,var(--ring))] focus-visible:outline-offset-1"
              >
                <span
                  className={cn(
                    "h-1.5 w-full rounded-full transition-colors",
                    mine.viewed
                      ? "bg-emerald-500 group-hover:bg-emerald-600"
                      : commit.index === current
                        ? "bg-foreground/35 group-hover:bg-foreground/45"
                        : "bg-muted-foreground/20 group-hover:bg-muted-foreground/35",
                  )}
                />
                <span aria-hidden className="absolute top-0 left-1/2 flex -translate-x-1/2 gap-0.5">
                  {mine.open > 0 ? (
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        mine.waiting > 0 ? "bg-violet-500" : "bg-muted-foreground",
                      )}
                    />
                  ) : null}
                  {mine.undecided > 0 ? (
                    <span className="size-1.5 rounded-full bg-amber-500" />
                  ) : null}
                </span>
              </button>
            </Tip>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * What the branch is at a glance: its name, the plan version, its size, how far the reading has
 * come and where to carry on, then talk about no line in particular.
 */
export function BranchSummary() {
  const { state } = useReview();
  const { units, owners } = useDerived();
  const answers = useAnswers();
  const marks = useMarks();
  const files = new Set(state.units.map((u) => u.path)).size;
  const lines = state.commits
    .map((c) => commitStats(c, units, owners))
    .reduce((sum, s) => ({ added: sum.added + s.added, removed: sum.removed + s.removed }), {
      added: 0,
      removed: 0,
    });
  const { answered, asked } = answeredCount(state.previous);
  const said = answersLine(state.version, answered, asked);
  const general = state.comments.filter((c) => c.anchor.kind === "plan");
  const homeless = answers.filter((a) => a.place === null);
  const lost = usePlacements().filter((p) => p.commit === null);
  const open = marks.reduce((sum, m) => sum + m.open, 0);
  const undecided = marks.reduce((sum, m) => sum + m.undecided, 0);
  const next = continueAt(marks);
  return (
    <section aria-label="Branch" className="space-y-6 py-6">
      <div className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="min-w-0 font-semibold text-xl tracking-tight [overflow-wrap:anywhere]">
            {state.anchor.branch} <span className="font-normal text-muted-foreground">→</span>{" "}
            {state.anchor.baseRef}
          </h1>
          <Badge variant="outline" className="text-muted-foreground">
            plan v{state.version}
          </Badge>
        </div>
        <p className="text-muted-foreground text-sm">
          {plural(state.commits.length, "commit")} · {plural(files, "file")} ·{" "}
          <span className="text-emerald-700 tabular-nums dark:text-emerald-400">
            +{lines.added}
          </span>{" "}
          <span className="text-rose-700 tabular-nums dark:text-rose-400">−{lines.removed}</span>
          {open === 0 ? null : <> · {plural(open, "open thread")}</>}
          {undecided === 0 ? null : (
            <> · {undecided === 1 ? "1 concern to decide" : `${undecided} concerns to decide`}</>
          )}
        </p>
        <div className="space-y-1.5">
          <Progress marks={marks} />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
            <span
              className={cn(
                "flex items-center gap-1 tabular-nums",
                next === null ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground",
              )}
            >
              {next === null ? <CheckIcon aria-hidden className="size-4" /> : null}
              {viewedOf(marks)}
            </span>
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {said === null ? null : (
                <span className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">{said}</span>
                  <Button
                    variant="link"
                    size="xs"
                    className="h-6 px-0"
                    onClick={() => toFirstAnswer(firstAnswered(state.previous))}
                  >
                    First answer →
                  </Button>
                </span>
              )}
              {next === null ? null : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={(event) => scrollToCommit(next, { smooth: fromPointer(event) })}
                >
                  Continue: commit {next + 1}
                  <ArrowDownIcon aria-hidden />
                </Button>
              )}
            </span>
          </div>
        </div>
      </div>
      {general.length + homeless.length + lost.length === 0 ? null : (
        <div className="space-y-2">
          <h2 className="font-medium text-sm">Branch discussion</h2>
          {homeless.map((card) => (
            <AnswerCard key={card.id} card={card} className="ml-0" />
          ))}
          {lost.map((placed) => (
            <CarriedCard key={placed.comment.id} placement={placed} className="ml-0" />
          ))}
          {general.map((comment) => (
            <ThreadCard key={comment.id} comment={comment} className="ml-0" />
          ))}
        </div>
      )}
    </section>
  );
}
