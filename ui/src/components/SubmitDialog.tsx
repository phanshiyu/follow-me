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
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { api } from "../lib/api.ts";
import { titleOf } from "../lib/commit.ts";
import { isMac } from "../lib/definition.ts";
import { flash } from "../lib/jump.ts";
import { continueAt } from "../lib/outline.ts";
import { navigate } from "../lib/route.ts";
import type { PlacedConcern, ProjectedCommit } from "../lib/wire.ts";
import { scrollToCommit, usePage } from "../page.tsx";
import { useReview } from "../store.tsx";
import { WriteButton } from "./Gate.tsx";
import { useMarks } from "./Index.tsx";
import { SeverityChip } from "./Severity.tsx";

/** The Submit shortcut as this platform writes it. */
export const SUBMIT_KEYS = isMac(navigator.platform) ? "⌘⇧↵" : "Ctrl+Shift+Enter";

/** Centres a card, flashes it and gives it focus, so the next Tab starts there. */
function land(card: HTMLElement): void {
  card.scrollIntoView({ block: "center" });
  if (!card.hasAttribute("tabindex")) card.tabIndex = -1;
  card.focus({ preventScroll: true });
  flash(card);
}

/** A thread's card when it is on the page, else the commit it belongs to. */
function goToThread(id: string, commit: number | null): void {
  const card = document.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(id)}"]`);
  if (card !== null) land(card);
  else if (commit !== null) scrollToCommit(commit);
}

/** The first unresolved thread on the page. */
function firstOpenThread(): void {
  const card = document.querySelector<HTMLElement>("article[data-open-thread]");
  if (card !== null) land(card);
}

type Undecided = { readonly concern: PlacedConcern; readonly commit: ProjectedCommit };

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
      <span className="font-semibold text-base text-foreground tabular-nums">{value}</span>
      <span className="text-muted-foreground text-xs">{label}</span>
    </>
  );
  const box = "flex min-w-0 flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left";
  if (onGo === null) return <div className={box}>{body}</div>;
  return (
    <button
      type="button"
      onClick={onGo}
      aria-label={`${value} ${label}: go to the first`}
      className={cn(
        box,
        "outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[color:var(--focus,var(--ring))] focus-visible:outline-offset-2",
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
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { state, run, refresh } = useReview();
  const marks = useMarks();
  const { resolved } = usePage();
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
  const onBranch = said.filter((c) => c.anchor.kind === "plan" && !resolved.has(c.id)).length;
  const openThreads = marks.reduce((sum, m) => sum + m.open, onBranch);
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
  const decide = (id: PlacedConcern["id"], decision: "kept" | "dismissed") =>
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
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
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
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Figure label="Flags" value={`${flags.length}`} onGo={toFirst(flags)} />
          <Figure label="Questions" value={`${questions.length}`} onGo={toFirst(questions)} />
          <Figure
            label="Open threads"
            value={`${openThreads}`}
            onGo={openThreads === 0 ? null : () => go(firstOpenThread)}
          />
          <Figure
            label="Unviewed"
            value={`${unviewed} of ${marks.length}`}
            onGo={firstUnviewed === null ? null : () => go(() => scrollToCommit(firstUnviewed))}
          />
        </div>
        {nothing ? (
          <p className="text-muted-foreground">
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
              <span className="font-medium text-sm">
                {undecided.length} agent concern{undecided.length === 1 ? "" : "s"} undecided
              </span>
              <span className="flex gap-1">
                <WriteButton size="xs" variant="outline" onClick={() => void decideAll("kept")}>
                  Keep all
                </WriteButton>
                <WriteButton size="xs" variant="ghost" onClick={() => void decideAll("dismissed")}>
                  Dismiss all
                </WriteButton>
              </span>
            </div>
            <ul
              aria-label="Undecided concerns"
              className="scroll-fade-y max-h-[40vh] divide-y overflow-y-auto rounded-lg border text-sm"
            >
              {undecided.map(({ concern, commit }) => (
                <li
                  key={concern.id}
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1.5 px-3 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
                >
                  <SeverityChip severity={concern.severity} />
                  <button
                    type="button"
                    className="rounded-sm text-left outline-none hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[color:var(--focus,var(--ring))]"
                    onClick={() => go(() => goToThread(concern.id, commit.index))}
                  >
                    {concern.text}
                    <span className="text-muted-foreground">
                      {" "}
                      · {commit.index + 1}. {titleOf(commit.message)}
                    </span>
                  </button>
                  <span className="col-span-2 flex justify-end gap-1 sm:col-span-1">
                    <WriteButton
                      size="xs"
                      variant="outline"
                      aria-label={`Keep: ${concern.text}`}
                      onClick={() => void decide(concern.id, "kept")}
                    >
                      Keep
                    </WriteButton>
                    <WriteButton
                      size="xs"
                      variant="ghost"
                      aria-label={`Dismiss: ${concern.text}`}
                      onClick={() => void decide(concern.id, "dismissed")}
                    >
                      Dismiss
                    </WriteButton>
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground text-xs">
              Undecided concerns are left out of the report.
            </p>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Go back
          </Button>
          <WriteButton disabled={busy} onClick={() => void submit()}>
            Submit and hand off
            <kbd className="ml-1 rounded bg-primary-foreground/15 px-1 font-mono font-normal text-[11px]">
              {SUBMIT_KEYS}
            </kbd>
          </WriteButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
