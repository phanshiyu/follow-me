import { ArrowDownIcon, CheckIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Mark } from "@/components/ui/mark";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { answeredCount } from "../lib/answers.ts";
import { api } from "../lib/api.ts";
import { composeComment, type Draft } from "../lib/compose.ts";
import { flash, jumpToThread } from "../lib/jump.ts";
import { answersLine, continueAt, firstAnswered } from "../lib/outline.ts";
import { commitStats } from "../lib/rows.ts";
import { scrollToMiddle } from "../lib/scroll.ts";
import { fromPointer, scrollToCommit } from "../page.tsx";
import { useAnswers, useDerived, usePlacements, useReview } from "../store.tsx";
import { AnswerCard } from "./Cards.tsx";
import { CarriedCard } from "./Carried.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { WriteButton } from "./Gate.tsx";
import { boxActions } from "./Hunk.tsx";
import { useMarks, useOpenThreads } from "./Index.tsx";
import { useInMargin } from "./Margin.tsx";
import { TitleSpine } from "./Spine.tsx";
import { ThreadCard } from "./Thread.tsx";

function usePostOnBranch() {
  const { run } = useReview();
  return (draft: Draft) =>
    run(() =>
      api.comment(composeComment({ kind: "plan" }, { commitMessage: "", path: null }, draft)),
    );
}

/** "Ask about the branch": a question or flag on no line in particular, beside its discussion. */
function AskBranch() {
  const [open, setOpen] = useState(false);
  const post = usePostOnBranch();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <WriteButton variant="text" size="xs" className="text-[13px]">
          <MessageCircleQuestionIcon aria-hidden />
          Ask about the branch
        </WriteButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(420px,calc(100vw-24px))] p-0">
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
  scrollToMiddle(card);
  flash(card);
}

/** "+189 −91" in the sentence's own figures, a side that is zero left out. */
function Lines({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="whitespace-nowrap">
      {added === 0 ? null : <span className="text-add">+{added}</span>}
      {added === 0 || removed === 0 ? null : " "}
      {removed === 0 ? null : <span className="text-del">−{removed}</span>}
    </span>
  );
}

/**
 * What the branch is at a glance: its name, the plan version, its size and where to carry on, with
 * the talk about no line in particular beside it, in the margin where the page has one.
 */
export function BranchSummary() {
  const { state } = useReview();
  const { units, owners } = useDerived();
  const answers = useAnswers();
  const marks = useMarks();
  const inMargin = useInMargin();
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
  const open = useOpenThreads(marks);
  const undecided = marks.reduce((sum, m) => sum + m.undecided, 0);
  const next = continueAt(marks);
  return (
    <section aria-label="Branch" className="relative pt-10 pb-8">
      {/* In the left gutter, where each chapter hangs its number; above the title where there is none. */}
      <Mark className="mb-3 h-5 w-auto folio:absolute folio:top-[68px] folio:right-[calc(100%+18px)] folio:mb-0 folio:h-7" />
      <div
        data-title-page
        className={cn(
          inMargin &&
            "grid grid-cols-[minmax(0,1fr)_var(--margin-w)] items-start gap-x-[var(--margin-gap)]",
        )}
      >
        <div className="max-w-[680px]">
          <p className="smallcaps font-serif text-entry text-muted-foreground">
            Review of · <span className="whitespace-nowrap">plan v{state.version}</span>
          </p>
          <h1 className="mt-1 font-medium font-serif text-chapter text-foreground tracking-[-0.015em] [overflow-wrap:anywhere] sm:text-title">
            {state.anchor.branch}
            <span className="mt-1 block font-normal text-lede text-muted-foreground italic">
              {" "}
              into {state.anchor.baseRef}
            </span>
          </h1>
          <p className="mt-5 font-serif text-body text-foreground/85">
            {plural(state.commits.length, "commit")} · {plural(files, "file")}
            {lines.added + lines.removed === 0 ? null : (
              <>
                {" "}
                · <Lines added={lines.added} removed={lines.removed} />
              </>
            )}
            {open === 0 ? null : <> · {plural(open, "open thread")}</>}
            {undecided === 0 ? null : (
              <>
                {" "}
                ·{" "}
                <span className="whitespace-nowrap text-amber-ink">
                  {plural(undecided, "concern")} to decide
                </span>
              </>
            )}
          </p>
          <div className="mt-6 empty:hidden">
            <TitleSpine />
          </div>
          <div className="mt-7 flex flex-wrap items-baseline gap-x-6 gap-y-2">
            {next === null ? (
              <span className="flex items-center gap-2 font-serif text-lede text-foreground italic">
                Read through
                <CheckIcon aria-hidden className="size-4 text-add" />
              </span>
            ) : (
              <Button
                variant="ink"
                size="sm"
                className="text-[15px]"
                onClick={(event) => scrollToCommit(next, { smooth: fromPointer(event) })}
              >
                {next === 0 ? "Begin reading" : `Continue: commit ${next + 1}`}
                <ArrowDownIcon aria-hidden />
              </Button>
            )}
            {said === null ? null : (
              <span className="flex items-baseline gap-2">
                <span className="font-serif text-[15px] text-muted-foreground italic">{said}</span>
                <Button
                  variant="ink"
                  size="sm"
                  className="text-[13px]"
                  onClick={() => toFirstAnswer(firstAnswered(state.previous))}
                >
                  First answer
                  <ArrowDownIcon aria-hidden />
                </Button>
              </span>
            )}
          </div>
        </div>
        <div
          data-margin-list={inMargin ? "" : undefined}
          className={cn("space-y-4", !inMargin && "mt-8 max-w-[680px]")}
        >
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="smallcaps font-serif text-entry text-muted-foreground">
              Branch discussion
            </h2>
            <AskBranch />
          </div>
          {homeless.map((card) => (
            <AnswerCard key={card.id} card={card} className="mx-0" />
          ))}
          {lost.map((placed) => (
            <CarriedCard key={placed.comment.id} placement={placed} className="mx-0" />
          ))}
          {general.map((comment) => (
            <ThreadCard key={comment.id} comment={comment} className="mx-0" />
          ))}
        </div>
      </div>
    </section>
  );
}
