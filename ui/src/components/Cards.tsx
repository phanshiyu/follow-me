import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { type AnswerCard as Answer, askAgain } from "../lib/answers.ts";
import { api } from "../lib/api.ts";
import { asText } from "../lib/bytes.ts";
import { describeRows } from "../lib/rows.ts";
import { bodyIndexes } from "../lib/selection.ts";
import { tintRows } from "../lib/tint.ts";
import type { CommentResponse, PlacedConcern, Severity } from "../lib/wire.ts";
import { scrollToCommit } from "../page.tsx";
import { useActions, useDerived, useReviewSelect } from "../store.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { WriteButton } from "./Gate.tsx";
import { Markdown } from "./Markdown.tsx";
import { SEVERITIES, SeverityChip } from "./Severity.tsx";
import {
  AgentText,
  Card,
  Dot,
  ResolveButton,
  ResolvedRow,
  Signature,
  Text,
  Ticked,
  Turn,
  TurnHead,
} from "./Thread.tsx";

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

/** The agent's concern as a review comment it would leave: Keep makes it a flag, Dismiss folds it. */
export function ConcernCard({
  concern,
  className,
  commit,
}: {
  concern: PlacedConcern;
  className?: string;
  /** The commit whose hunk shows the concern's lines; they are tinted while the card has focus. */
  commit?: number;
}) {
  const { run } = useActions();
  const lines = useConcernLines(concern);
  const hover = useTint(commit, concern.unit, lines?.rows ?? null);
  const decision = useReviewSelect((view) =>
    view.state.concerns.find((d) => d.concern === concern.id),
  );
  const [picked, setPicked] = useState<Severity | null>(null);
  const severity = decision?.severity ?? picked ?? concern.severity;
  const decide = (verdict: "kept" | "dismissed", level: Severity = severity) =>
    run(() => api.decide(concern.id, verdict, level === concern.severity ? undefined : level));
  if (decision?.decision === "dismissed") {
    return (
      <Card
        label="Dismissed concern"
        className={cn(
          "flex items-baseline gap-2 border-transparent bg-transparent py-1.5 text-muted-foreground",
          className,
        )}
      >
        <span className="min-w-0 truncate font-serif text-[15px] italic">
          Dismissed — <Ticked text={firstLine(concern.text)} />
        </span>
        <WriteButton
          variant="text"
          size="xs"
          className="ml-auto"
          onClick={() => void decide("kept")}
        >
          Keep instead
        </WriteButton>
      </Card>
    );
  }
  const kept = decision?.decision === "kept";
  return (
    <Card label="Agent concern" open={!kept} threadId={concern.id} className={className}>
      <span ref={hover} hidden />
      <div className="meta mb-1.5 flex min-h-6 flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground">
        <Signature author="agent" />
        <Dot />
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`Severity ${severity}`}
            className="-mx-1 flex h-6 items-center gap-0.5 rounded-sm px-1 outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus,var(--ring))]"
          >
            <SeverityChip severity={severity}>
              <ChevronDownIcon aria-hidden className="size-3 opacity-70" />
            </SeverityChip>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-32">
            {SEVERITIES.map((level) => (
              <DropdownMenuItem
                key={level}
                onSelect={() => (kept ? void decide("kept", level) : setPicked(level))}
              >
                {level}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Dot />
        <span>{concern.kind}</span>
        {lines === null ? null : (
          <span className="tabular-nums">
            <span aria-hidden className="text-muted-foreground/70">
              ·{" "}
            </span>
            {lines.label}
          </span>
        )}
      </div>
      <div className="border-violet-ink border-l-2 pl-3">
        <AgentText>{concern.text}</AgentText>
      </div>
      <div className="mt-2.5 flex items-center gap-4">
        {kept ? (
          <span className="meta flex items-center gap-1 font-semibold text-add">
            <CheckIcon aria-hidden className="size-3.5" />
            Kept · in your review
          </span>
        ) : (
          <WriteButton variant="ink" size="xs" onClick={() => void decide("kept")}>
            Keep it
          </WriteButton>
        )}
        <WriteButton variant="text" size="xs" onClick={() => void decide("dismissed")}>
          Dismiss
        </WriteButton>
      </div>
    </Card>
  );
}

/**
 * Tints a concern's rows while its card is hovered or holds focus. Hovering only paints the
 * code, so it is listened for here rather than written as handlers on a static element.
 */
function useTint(commit: number | undefined, unit: string | undefined, rows: number[] | null) {
  const key = rows?.join(",") ?? "";
  return useCallback(
    (marker: HTMLElement | null) => {
      // The marker sits inside the card; the card is what is hovered and focused.
      const element = marker?.closest("article");
      if (!element || commit === undefined || unit === undefined || key === "") return;
      const lines = key.split(",").map(Number);
      let undo: (() => void) | null = null;
      const on = () => {
        undo ??= tintRows(commit, unit, lines);
      };
      const off = (event: Event) => {
        const next = event instanceof FocusEvent ? event.relatedTarget : null;
        if (next instanceof Node && element.contains(next)) return;
        undo?.();
        undo = null;
      };
      element.addEventListener("pointerenter", on);
      element.addEventListener("pointerleave", off);
      element.addEventListener("focusin", on);
      element.addEventListener("focusout", off);
      return () => {
        undo?.();
        element.removeEventListener("pointerenter", on);
        element.removeEventListener("pointerleave", off);
        element.removeEventListener("focusin", on);
        element.removeEventListener("focusout", off);
      };
    },
    [commit, unit, key],
  );
}

/** The body rows a concern names in its hunk and how they read: "lines 39–40". */
function useConcernLines(
  concern: PlacedConcern,
): { readonly rows: number[]; readonly label: string } | null {
  const { units, numbers } = useDerived();
  const unit = concern.unit === undefined ? undefined : units.get(concern.unit);
  if (unit?.kind !== "hunk" || concern.lines === undefined || concern.lines.length === 0)
    return null;
  const rows = bodyIndexes(unit.body, concern.lines);
  const label = describeRows(unit.body, numbers.get(unit.id) ?? [], rows).replaceAll("-", "–");
  return label === "" ? null : { rows, label };
}

/** What a plan's response did with a question: "Answered", "Deferred" and so on. */
export function responseStatus(status: CommentResponse["status"] | undefined): string {
  if (status === "answered") return "Answered";
  if (status === "deferred") return "Deferred";
  if (status === undefined) return "Not answered";
  return "Answered by changing the plan";
}

/** A question from the previous version with the agent's answer, where the answer now lives. */
export function AnswerCard({ card, className }: { card: Answer; className?: string }) {
  const { run } = useActions();
  const version = useReviewSelect((view) => view.state.version);
  const previous = useReviewSelect((view) => view.state.previous?.version);
  const [asking, setAsking] = useState(false);
  const { comment, response, place } = card;
  const resolve = (resolved: boolean) => run(() => api.resolve(card.id, resolved));
  if (card.resolved) {
    return (
      <ResolvedRow
        label="Resolved answer"
        text={comment.body}
        replies={(comment.replies?.length ?? 0) + (response === null ? 0 : 1)}
        onReopen={() => void resolve(false)}
        className={className}
      />
    );
  }
  const lines = comment.context.lines ?? [];
  return (
    <Card label="Answer to your question" open className={className}>
      <TurnHead author="reviewer" verb={`asked in v${previous}`} at={comment.createdAt} />
      <Text>{comment.body}</Text>
      {lines.length > 0 ? (
        <pre className="mt-2 overflow-x-auto rounded-sm bg-code-paper px-2 py-1 font-mono text-xs">
          {lines.map(asText).join("\n")}
        </pre>
      ) : null}
      {response === null ? (
        <p className="mt-2 font-serif text-entry text-muted-foreground italic">
          Not answered in v{version}.
        </p>
      ) : (
        <Turn author="agent" verb={`in v${version} · ${responseStatus(response.status)}`}>
          <div className="voice-agent">
            <Markdown text={response.note} />
          </div>
        </Turn>
      )}
      {place === null && comment.anchor.kind === "hunk" ? (
        <p className="mt-2 font-serif text-entry text-muted-foreground italic">
          The code you asked about has changed since.
        </p>
      ) : null}
      {(place?.continues ?? []).map((index) => (
        <Button key={index} variant="link" size="xs" onClick={() => scrollToCommit(index)}>
          continues in commit {index + 1}
        </Button>
      ))}
      {asking ? (
        <CommentBox
          className="mt-3 shadow-none"
          kind="ask"
          kinds={false}
          label="Ask again"
          placeholder="What is still unclear?"
          draftKey={`again|${card.id}`}
          onCancel={() => setAsking(false)}
          actions={() => [
            {
              label: "Ask again",
              primary: true,
              run: (d) => run(() => api.comment(askAgain(card, d.body))),
            },
          ]}
        />
      ) : (
        <div className="mt-2.5 flex gap-4">
          <WriteButton variant="text" size="xs" onClick={() => setAsking(true)}>
            Ask again
          </WriteButton>
          <ResolveButton onClick={() => void resolve(true)} />
        </div>
      )}
    </Card>
  );
}
