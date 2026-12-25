import { CheckIcon, ChevronDownIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { type AnswerCard as Answer, askAgain } from "../lib/answers.ts";
import { api } from "../lib/api.ts";
import { asText } from "../lib/bytes.ts";
import { describeRows } from "../lib/rows.ts";
import { bodyIndexes } from "../lib/selection.ts";
import { tintRows } from "../lib/tint.ts";
import { plainText } from "../lib/unread.ts";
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
  Part,
  ResolveButton,
  ResolvedRow,
  Signature,
  Text,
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
  /** A kept concern opened from its line, to read it whole or change how severe it is. */
  const [open, setOpen] = useState(false);
  // Whichever of the line and the card replaces the other takes the focus that was on it.
  const toggled = useRef(false);
  const takeFocus = useCallback((button: HTMLButtonElement | null) => {
    if (button === null || !toggled.current) return;
    toggled.current = false;
    button.focus({ preventScroll: true });
  }, []);
  // The pick counts only until there is a decision; after that the decision says it all.
  const severity =
    decision === undefined ? (picked ?? concern.severity) : (decision.severity ?? concern.severity);
  const decide = (verdict: "kept" | "dismissed", level: Severity = severity) =>
    run(() => api.decide(concern.id, verdict, level === concern.severity ? undefined : level));
  const kept = decision?.decision === "kept";
  const flip = () => {
    toggled.current = true;
    setOpen((was) => !was);
  };
  if (decision !== undefined && !(kept && open)) {
    const Icon = kept ? CheckIcon : XIcon;
    const line = (
      <>
        <Icon aria-hidden className={cn("size-3.5 shrink-0 self-center", kept && "text-add")} />
        {kept ? <SeverityChip severity={severity} /> : null}
        <span className="min-w-0 truncate font-serif text-[15px] italic">
          {kept ? "Kept" : "Dismissed"} — {plainText(firstLine(concern.text))}
        </span>
      </>
    );
    return (
      <Card
        label={kept ? "Kept concern" : "Dismissed concern"}
        threadId={concern.id}
        className={cn(
          "flex items-baseline gap-2 border-transparent bg-transparent py-1.5 text-muted-foreground",
          className,
        )}
      >
        <span ref={hover} hidden />
        {kept ? (
          <button
            ref={takeFocus}
            type="button"
            aria-expanded={false}
            onClick={flip}
            className="flex min-w-0 flex-1 items-baseline gap-2 rounded-sm text-left outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] max-sm:min-h-11 max-sm:items-center"
          >
            {line}
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 self-center" />
          </button>
        ) : (
          <span className="flex min-w-0 items-baseline gap-2">{line}</span>
        )}
        <WriteButton
          variant="text"
          size="xs"
          className="ml-auto max-sm:min-h-11"
          onClick={() => void decide(kept ? "dismissed" : "kept")}
        >
          {kept ? "Dismiss" : "Keep instead"}
        </WriteButton>
      </Card>
    );
  }
  return (
    <Card
      label={kept ? "Kept concern" : "Agent concern"}
      open={!kept}
      threadId={concern.id}
      className={className}
    >
      <span ref={hover} hidden />
      <div className="meta mb-1.5 flex min-h-6 flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground">
        <Signature author="agent" />
        <Part>
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Severity ${severity}`}
              className="-mx-1 flex h-6 items-center gap-0.5 rounded-sm px-1 outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus,var(--ring))] max-sm:-my-2.5 max-sm:h-11"
            >
              <SeverityChip severity={severity}>
                <ChevronDownIcon aria-hidden className="size-3 opacity-70" />
              </SeverityChip>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-36">
              <DropdownMenuRadioGroup value={severity}>
                {SEVERITIES.map((level) => (
                  <DropdownMenuRadioItem
                    key={level}
                    value={level}
                    onSelect={() => (kept ? void decide("kept", level) : setPicked(level))}
                  >
                    <SeverityChip severity={level} />
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </Part>
        <Part>
          <span>{concern.kind.replace("-", " ")}</span>
        </Part>
        {lines === null ? null : (
          <Part>
            <span className="tabular-nums">{lines.label}</span>
          </Part>
        )}
      </div>
      <div className="border-violet-ink border-l-2 pl-3">
        <AgentText>{concern.text}</AgentText>
      </div>
      <div data-actions className="mt-2.5 flex items-center gap-4">
        {kept ? (
          <button
            ref={takeFocus}
            type="button"
            aria-expanded
            onClick={flip}
            className="meta flex items-center gap-1 rounded-sm font-semibold text-add outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
          >
            <CheckIcon aria-hidden className="size-3.5" />
            Kept
            <ChevronDownIcon aria-hidden className="size-3.5" />
          </button>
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
          className="mt-3"
          bare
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
        <div data-actions className="mt-2.5 flex gap-4">
          <WriteButton variant="text" size="xs" onClick={() => setAsking(true)}>
            Ask again
          </WriteButton>
          <ResolveButton onClick={() => void resolve(true)} />
        </div>
      )}
    </Card>
  );
}
