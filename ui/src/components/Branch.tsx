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
import { TitleSpine } from "./Spine.tsx";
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
  // Only its icon shows, so a tooltip names it.
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <WriteButton
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          tip="Ask about the branch"
        >
          <MessageCircleQuestionIcon aria-hidden />
          <span className="sr-only">Ask about the branch</span>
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
  const read = next === null;
  return (
    <section aria-label="Branch" className="pt-14 pb-16 sm:pt-16">
      <div className="max-w-[880px]">
        <p className="smallcaps font-serif text-entry text-muted-foreground">Review of</p>
        <h1 className="mt-1 font-medium font-serif text-[28px] text-foreground leading-[34px] tracking-[-0.015em] [overflow-wrap:anywhere] sm:text-title">
          {state.anchor.branch}
          <span className="mt-1 block font-normal text-lede text-muted-foreground italic">
            {" "}
            into {state.anchor.baseRef}
          </span>
        </h1>
        <p className="mt-5 font-serif text-body text-foreground/85 oldstyle-nums">
          {plural(state.commits.length, "commit")} · {plural(files, "file")} ·{" "}
          <span className="font-sans text-[15px] text-add tabular-nums">+{lines.added}</span>{" "}
          <span className="font-sans text-[15px] text-del tabular-nums">−{lines.removed}</span>
          {open === 0 ? null : <> · {plural(open, "open thread")}</>}
          {undecided === 0 ? null : (
            <>
              {" "}
              ·{" "}
              <span className="whitespace-nowrap text-vermilion">
                {undecided === 1 ? "1 concern to decide" : `${undecided} concerns to decide`}
              </span>
            </>
          )}
          <span className="smallcaps ml-2 text-muted-foreground">plan v{state.version}</span>
        </p>
        <div className="mt-9 max-w-[560px]">
          <TitleSpine />
        </div>
        <div className="mt-7 flex flex-wrap items-baseline gap-x-6 gap-y-2">
          {read ? (
            <span className="flex items-center gap-2 font-serif text-lede text-foreground italic">
              Read through
              <CheckIcon aria-hidden className="size-4 text-add" />
              <span className="smallcaps text-[15px] text-muted-foreground not-italic">
                {viewedOf(marks)}
              </span>
            </span>
          ) : (
            <>
              <Button
                variant="ink"
                size="sm"
                className="text-[15px]"
                onClick={(event) => scrollToCommit(next, { smooth: fromPointer(event) })}
              >
                {next === 0 ? "Begin reading" : `Continue: commit ${next + 1}`}
                <ArrowDownIcon aria-hidden />
              </Button>
              <span className="smallcaps font-serif text-[15px] text-muted-foreground oldstyle-nums">
                {viewedOf(marks)}
              </span>
            </>
          )}
          {said === null ? null : (
            <span className="flex items-baseline gap-2">
              <span className="font-serif text-[15px] text-muted-foreground italic">{said}</span>
              <Button
                variant="text"
                size="xs"
                onClick={() => toFirstAnswer(firstAnswered(state.previous))}
              >
                First answer →
              </Button>
            </span>
          )}
        </div>
      </div>
      {general.length + homeless.length + lost.length === 0 ? null : (
        <div className="mt-14 max-w-[760px] space-y-2">
          <h2 className="smallcaps flex items-center gap-3 font-serif text-entry text-muted-foreground after:h-px after:flex-1 after:bg-border">
            Branch discussion
          </h2>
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
