import { type KeyboardEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { api } from "../lib/api.ts";
import { isMac } from "../lib/definition.ts";
import { continueAt } from "../lib/outline.ts";
import { navigate } from "../lib/route.ts";
import { bareTitle } from "../lib/title.ts";
import { goToThread, landOn, scrollToCommit } from "../page.tsx";
import { useReview } from "../store.tsx";
import { WriteButton } from "./Gate.tsx";
import { useMarks, useOpenThreads } from "./Index.tsx";
import { SeverityChip } from "./Severity.tsx";
import { Ticked } from "./Thread.tsx";

/** The Submit shortcut as this platform writes it. */
export const SUBMIT_KEYS = isMac(navigator.platform) ? "⌘⇧↵" : "Ctrl+Shift+Enter";

/** The first unresolved thread on the page. */
function firstOpenThread(): void {
  const card = document.querySelector<HTMLElement>("article[data-open-thread]");
  if (card !== null) landOn(card);
}

// Named from the store rather than wire.ts, which the contract keeps components from importing.
type Commit = ReturnType<typeof useReview>["state"]["commits"][number];
type Concern = NonNullable<Commit["concerns"]>[number];
type Undecided = { readonly concern: Concern; readonly commit: Commit };

/** One figure of the summary; a way to the first of what it counts, when there is one. */
function Figure({
  label,
  value,
  onGo,
}: {
  label: string;
  value: string;
  onGo: (() => void) | null;
}) {
  const body = (
    <>
      <span className="font-serif text-chapter text-foreground leading-8 tabular-nums">
        {value}
      </span>
      <span className="meta text-muted-foreground">{label}</span>
    </>
  );
  const box =
    "flex min-w-0 flex-col items-start gap-0.5 border-border border-t pt-2 pb-1 text-left";
  if (onGo === null) return <div className={box}>{body}</div>;
  return (
    <button
      type="button"
      onClick={onGo}
      aria-label={`${value} ${label}: go to the first`}
      className={cn(
        box,
        "group outline-none hover:border-ochre focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[color:var(--focus,var(--ring))] focus-visible:outline-offset-2",
      )}
    >
      {body}
    </button>
  );
}

/**
 * Submit review: what the review holds at a glance, an optional summary, and the agent's concerns
 * nobody decided, each with Keep and Dismiss. Submitting finishes the review and opens the
 * hand-off. Comments are not held back, so it sends none.
 */
export function SubmitDialog({
  open,
  onOpenChange,
  onCommit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the dialog that commits the draft. */
  onCommit: () => void;
}) {
  const { state, run, refresh, shown } = useReview();
  const drafted = shown.total > 0 || (shown.draft?.names.length ?? 0) > 0;
  const marks = useMarks();
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  // Where to go once the dialog has closed and given focus back, so the jump keeps it.
  const pending = useRef<(() => void) | null>(null);
  const summaryBox = useRef<HTMLTextAreaElement>(null);
  const decided = new Set(state.concerns.map((d) => d.concern));
  const undecided: readonly Undecided[] = state.commits.flatMap((c) =>
    (c.concerns ?? []).filter((k) => !decided.has(k.id)).map((k) => ({ concern: k, commit: c })),
  );
  // Threads carried from earlier plan versions are still this review's.
  const said = [...state.comments, ...(state.carried ?? []).map((c) => c.comment)];
  const mine = said.filter((c) => c.author !== "agent");
  const flags = mine.filter((c) => c.kind !== "question");
  const questions = mine.filter((c) => c.kind === "question");
  const commitOf = (c: (typeof said)[number]) =>
    c.anchor.kind === "plan" ? null : c.anchor.commit;
  const openThreads = useOpenThreads(marks);
  const unviewed = marks.filter((m) => !m.viewed).length;
  const firstUnviewed = continueAt(marks);

  const go = (where: () => void) => {
    pending.current = where;
    onOpenChange(false);
  };
  const toFirst = (list: typeof said) => {
    const first = list[0];
    return first === undefined ? null : () => go(() => goToThread(first.id, commitOf(first)));
  };
  const decide = (id: Concern["id"], decision: "kept" | "dismissed") =>
    run(() => api.decide(id, decision));
  const decideAll = (decision: "kept" | "dismissed") =>
    run(async () => {
      for (const { concern } of undecided) await api.decide(concern.id, decision);
    });
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    const ok = await run(() => api.submit(summary));
    setBusy(false);
    if (!ok) return;
    await refresh().catch(() => undefined);
    onOpenChange(false);
    navigate("report");
  };
  const onKeys = (event: KeyboardEvent) => {
    if (event.key === "Enter" && event.shiftKey && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      void submit();
    }
  };
  const nothing = flags.length + questions.length + undecided.length === 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-xl"
        onKeyDown={onKeys}
        onOpenAutoFocus={(event) => {
          // The summary is where a reviewer starts; on a touch screen that would raise the keyboard.
          event.preventDefault();
          if (!window.matchMedia("(pointer: coarse)").matches) summaryBox.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          const where = pending.current;
          if (where === null) return;
          pending.current = null;
          event.preventDefault();
          where();
        }}
      >
        <DialogHeader>
          <DialogTitle>Submit review</DialogTitle>
          <DialogDescription>
            Your agent already has every flag and question. Submitting tells it you're done and
            opens the hand-off.
          </DialogDescription>
        </DialogHeader>
        {/* The body scrolls between the title and the buttons, so Submit is never below the fold. */}
        <div className="-mx-5 min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-0.5">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
            {flags.length === 0 ? null : (
              <Figure label="Flags" value={`${flags.length}`} onGo={toFirst(flags)} />
            )}
            {questions.length === 0 ? null : (
              <Figure label="Questions" value={`${questions.length}`} onGo={toFirst(questions)} />
            )}
            {openThreads === 0 ? null : (
              <Figure
                label="Open threads"
                value={`${openThreads}`}
                onGo={() => go(firstOpenThread)}
              />
            )}
            <Figure
              label="Read"
              value={`${marks.length - unviewed} of ${marks.length}`}
              onGo={firstUnviewed === null ? null : () => go(() => scrollToCommit(firstUnviewed))}
            />
          </div>
          {drafted ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <p className="font-serif text-[15px] italic">
                The fixes in your working tree are not committed yet.
              </p>
              <Button variant="outline" size="xs" onClick={() => go(onCommit)}>
                Commit the fixes
              </Button>
            </div>
          ) : nothing ? (
            <p className="font-serif text-[15px] text-muted-foreground italic">
              Nothing flagged. Submitting tells your agent the branch looks good.
            </p>
          ) : null}
          <Textarea
            ref={summaryBox}
            aria-label="Summary"
            placeholder="Summary for the agent (optional)"
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
          />
          {undecided.length === 0 ? null : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="smallcaps font-serif text-amber-ink text-entry">
                  {undecided.length} concern{undecided.length === 1 ? "" : "s"} to decide
                </span>
                {/* A pair for all of them earns its place once there are too many to press. */}
                {undecided.length <= 3 ? null : (
                  <span className="flex gap-4">
                    <WriteButton size="xs" variant="ink" onClick={() => void decideAll("kept")}>
                      Keep all
                    </WriteButton>
                    <WriteButton
                      size="xs"
                      variant="text"
                      onClick={() => void decideAll("dismissed")}
                    >
                      Dismiss all
                    </WriteButton>
                  </span>
                )}
              </div>
              <ul
                aria-label="Concerns to decide"
                className="divide-y divide-border border-border border-y text-sm"
              >
                {undecided.map(({ concern, commit }) => (
                  <li
                    key={concern.id}
                    className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 py-2.5 sm:grid-cols-[4.5rem_minmax(0,1fr)_auto]"
                  >
                    <SeverityChip severity={concern.severity} />
                    <button
                      type="button"
                      className="voice-agent rounded-sm text-left outline-none hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[color:var(--focus,var(--ring))]"
                      onClick={() => go(() => goToThread(concern.id, commit.index))}
                    >
                      <Ticked text={concern.text} />
                      <span className="text-muted-foreground">
                        {" "}
                        · {commit.index + 1}. {bareTitle(commit.message)}
                      </span>
                    </button>
                    <span className="col-span-2 flex justify-end gap-3 sm:col-span-1">
                      <WriteButton
                        size="xs"
                        variant="ink"
                        aria-label={`Keep: ${concern.text}`}
                        onClick={() => void decide(concern.id, "kept")}
                      >
                        Keep
                      </WriteButton>
                      <WriteButton
                        size="xs"
                        variant="text"
                        aria-label={`Dismiss: ${concern.text}`}
                        onClick={() => void decide(concern.id, "dismissed")}
                      >
                        Dismiss
                      </WriteButton>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="font-serif text-entry text-muted-foreground italic">
                Undecided concerns are left out of the report.
              </p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="text" className="text-[13px]" onClick={() => onOpenChange(false)}>
            Go back
          </Button>
          <WriteButton
            className="h-[30px] rounded-[4px] px-3 text-[13px]"
            disabled={busy}
            onClick={() => void submit()}
          >
            Submit review
            <Kbd className="ml-1 border-primary-foreground/30 font-normal">{SUBMIT_KEYS}</Kbd>
          </WriteButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
