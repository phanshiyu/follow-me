import { BotIcon, MoonIcon, UserIcon } from "lucide-react";
import { type ReactNode, type Ref, useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { api } from "../lib/api.ts";
import { flash } from "../lib/jump.ts";
import { useSeen } from "../lib/seen.ts";
import { ago, exactTime, timeOf } from "../lib/time.ts";
import { useNow } from "../lib/useNow.ts";
import type { CodeRef, WireComment } from "../lib/wire.ts";
import { usePage } from "../page.tsx";
import { useAgent, useReview } from "../store.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { Diagram } from "./Diagram.tsx";
import { Markdown } from "./Markdown.tsx";
import { RefBody } from "./Refs.tsx";
import { SeverityChip } from "./Severity.tsx";
import { StateMachine } from "./StateMachine.tsx";

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

/** Card chrome shared by threads, concerns and answers: indented to the code column. */
export function Card({
  children,
  className,
  label,
  open = false,
  threadId,
  ref,
}: {
  children: React.ReactNode;
  className?: string;
  label: string;
  /** An unresolved thread, which `u` steps through. */
  open?: boolean;
  /** The comment this card shows, so a notification can find and flash it. */
  threadId?: string;
  ref?: Ref<HTMLElement>;
}) {
  return (
    <article
      ref={ref}
      aria-label={label}
      data-open-thread={open ? "" : undefined}
      data-thread-id={threadId}
      className={cn(
        "my-2 ml-24 max-w-[760px] rounded-lg border bg-card p-3 font-sans text-sm shadow-xs",
        className,
      )}
    >
      {children}
    </article>
  );
}

export function Text({ children }: { children: string }) {
  return <p className="max-w-[72ch] whitespace-pre-wrap leading-6">{children}</p>;
}

type Author = "agent" | "reviewer";

/** Violet with a bot for the agent, a neutral person for the reviewer, the same size everywhere. */
export function Avatar({ author }: { author: Author }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-full",
        author === "agent"
          ? "bg-[var(--ref-violet)] text-white"
          : "bg-muted text-muted-foreground ring-1 ring-border ring-inset",
      )}
    >
      {author === "agent" ? <BotIcon className="size-3" /> : <UserIcon className="size-3" />}
    </span>
  );
}

/** "3 min ago", moving on by itself, with the exact time on hover. */
export function When({ at }: { at: string }) {
  const now = useNow();
  const ms = timeOf(at);
  if (ms === null) return null;
  return (
    <time dateTime={at} title={exactTime(ms)} className="whitespace-nowrap">
      {ago(ms, now)}
    </time>
  );
}

/**
 * Who said it and when: avatar, name, what they did, the time, and a violet dot while the agent's
 * words are new to the reader. `children` follows, for chips such as a severity.
 */
export function TurnHead({
  author,
  verb,
  at,
  fresh = false,
  children,
}: {
  author: Author;
  /** "asked", "flagged", "in v2 · Deferred". */
  verb?: string;
  at?: string;
  fresh?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="mb-1 flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
      <Avatar author={author} />
      <span className="font-medium text-foreground">{author === "agent" ? "Agent" : "You"}</span>
      {verb === undefined ? null : <span>{verb}</span>}
      {at === undefined ? null : (
        <>
          <span aria-hidden>·</span>
          <When at={at} />
        </>
      )}
      {fresh ? (
        <span className="flex items-center gap-1 font-medium text-[var(--ref-ink)]">
          <span aria-hidden className="size-2 rounded-full bg-[var(--ref-violet)]" />
          New
        </span>
      ) : null}
      {children}
    </div>
  );
}

/**
 * Whether the agent's turn behind this unread key is new to the reader. It marks itself read once
 * it is on screen, with one soft violet flash so the eye finds what just arrived.
 */
function useFresh(notice: string | null) {
  const { unread, markSeen } = useReview();
  const fresh = notice !== null && unread.some((n) => n.key === notice);
  const ref = useRef<HTMLDivElement>(null);
  const seen = useCallback(() => {
    if (notice === null) return;
    markSeen([notice]);
    if (ref.current !== null) flash(ref.current, "turn-flash");
  }, [notice, markSeen]);
  useSeen(ref, fresh, seen);
  return { fresh, ref };
}

/**
 * One turn under the opening words. The agent's carry a violet line, the reviewer's a grey one.
 */
export function Turn({
  author,
  verb,
  at,
  notice = null,
  children,
}: {
  author: Author;
  verb?: string;
  at?: string;
  /** The unread key this turn clears, such as "reply:r_x". */
  notice?: string | null;
  children: ReactNode;
}) {
  const { fresh, ref } = useFresh(notice);
  return (
    <div
      ref={ref}
      data-turn={author}
      className={cn(
        "mt-3 rounded-r-md border-l-2 py-0.5 pl-3",
        author === "agent" ? "border-[var(--ref-violet)]" : "border-border",
      )}
    >
      <TurnHead author={author} verb={verb} at={at} fresh={fresh} />
      {children}
    </div>
  );
}

const QUIET_MS = 5 * 60_000;

/**
 * What the reviewer waits on after their turn. With a listening agent the answer is coming; with
 * none, it comes the next time the agent runs follow-me. A server that does not say gets five
 * minutes of plain waiting first.
 */
export function WaitingLine({ since }: { since: string | null }) {
  const agent = useAgent();
  const now = useNow();
  const sent = since === null ? null : timeOf(since);
  const quiet = sent !== null && now - sent > QUIET_MS;
  const away = agent === null ? quiet : !agent.listening;
  return (
    <p
      role="status"
      data-waiting={away ? "away" : "listening"}
      className="mt-3 flex items-center gap-1.5 text-muted-foreground text-xs"
    >
      {away ? (
        <>
          <MoonIcon aria-hidden className="size-3.5 shrink-0" />
          <span>
            {agent === null ? "No reply yet. " : ""}Your agent picks this up the next time it runs
            follow-me.
          </span>
        </>
      ) : (
        <>
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--ref-violet)]" />
          <span className="shimmer font-medium">Waiting for the agent</span>
          {agent?.listening ? <span>· it's listening</span> : null}
        </>
      )}
    </p>
  );
}

/** When the reviewer spoke last and the agent owes an answer, the time they spoke; else null. */
export function waitingSince(comment: WireComment): string | null {
  const replies = comment.replies ?? [];
  const last = replies.at(-1);
  if (last !== undefined) return last.author === "reviewer" ? last.createdAt : null;
  return comment.author !== "agent" && comment.kind === "question" ? comment.createdAt : null;
}

function WaitingFor({ comment }: { comment: WireComment }) {
  const since = waitingSince(comment);
  return since === null ? null : <WaitingLine since={since} />;
}

/** The words of a turn; a reply that only carries a diagram has none. */
function Body({
  author,
  text,
  refs,
  id,
  own,
}: {
  author: Author;
  text: string;
  refs: readonly CodeRef[] | undefined;
  id: string;
  own: number | null;
}) {
  if (text.trim() === "") return null;
  if (author !== "agent") return <Markdown text={text} />;
  if (refs === undefined || refs.length === 0) return <Markdown text={text} />;
  return <RefBody id={id} text={text} refs={refs} own={own} />;
}

function verbOf(comment: WireComment): string | undefined {
  if (comment.author === "agent") return undefined;
  return comment.kind === "question" ? "asked" : "flagged";
}

/**
 * Notices about this thread that no single turn clears, such as a new plan version that moved it:
 * read once the card itself is on screen.
 */
function useCardSeen(id: string, turns: ReadonlySet<string>) {
  const { unread, markSeen } = useReview();
  const keys = unread.filter((n) => n.thread === id && !turns.has(n.key)).map((n) => n.key);
  const ref = useRef<HTMLElement>(null);
  const joined = keys.join("\n");
  const seen = useCallback(() => markSeen(joined.split("\n")), [joined, markSeen]);
  useSeen(ref, keys.length > 0, seen);
  return ref;
}

/** A thread inline under its lines: the opening words, the replies, Reply and Resolve. */
export function ThreadCard({
  comment,
  className,
  chip,
  extra,
  after,
  answered = false,
  label,
}: {
  comment: WireComment;
  className?: string;
  /** The card's accessible name, when the kind of thread does not say enough. */
  label?: string;
  /** A tag beside the author, such as "Code changed since you asked". */
  chip?: ReactNode;
  /** Shown under the opening words, above the replies. */
  extra?: ReactNode;
  /** Shown after the replies, such as what a later plan version answered. */
  after?: ReactNode;
  /** The agent already answered outside the replies, as a later plan version does. */
  answered?: boolean;
}) {
  const { run } = useReview();
  const { resolved, setLocallyResolved } = usePage();
  const [replying, setReplying] = useState(false);
  const own = comment.anchor.kind === "plan" ? null : comment.anchor.commit;
  const author = comment.author ?? "reviewer";
  const opening = author === "agent" ? `explain:${comment.id}` : null;
  const turns = new Set([
    ...(opening === null ? [] : [opening]),
    ...(comment.replies ?? []).map((r) => `reply:${r.id}`),
  ]);
  const cardRef = useCardSeen(comment.id, turns);
  const { fresh: openingFresh, ref: openingRef } = useFresh(opening);
  if (resolved.has(comment.id)) {
    return (
      <Card
        label="Resolved thread"
        threadId={comment.id}
        className="flex items-center gap-2 py-1.5 text-muted-foreground"
      >
        <span className="min-w-0 truncate">✓ Resolved · {firstLine(comment.body)}</span>
        <Button
          variant="link"
          size="xs"
          className="ml-auto"
          onClick={() => setLocallyResolved(comment.id, false)}
        >
          Reopen
        </Button>
      </Card>
    );
  }
  return (
    <Card
      ref={cardRef}
      label={label ?? (comment.kind === "question" ? "Question thread" : "Thread")}
      className={className}
      threadId={comment.id}
      open
    >
      <div ref={openingRef} data-turn={author} className="rounded-md">
        <TurnHead
          author={author}
          verb={verbOf(comment)}
          at={comment.createdAt}
          fresh={openingFresh}
        >
          {comment.severity === undefined ? null : <SeverityChip severity={comment.severity} />}
          {chip}
        </TurnHead>
        <Body author={author} text={comment.body} refs={comment.refs} id={comment.id} own={own} />
        {comment.diagram === undefined ? null : (
          <div className={cn(comment.body.trim() !== "" && "mt-2")}>
            <Diagram source={comment.diagram} title="The agent's diagram" />
          </div>
        )}
      </div>
      {extra}
      {(comment.replies ?? []).map((reply) => (
        <Turn
          key={reply.id}
          author={reply.author}
          at={reply.createdAt}
          notice={reply.author === "agent" ? `reply:${reply.id}` : null}
        >
          <Body author={reply.author} text={reply.body} refs={reply.refs} id={reply.id} own={own} />
          {reply.diagram === undefined ? null : (
            <div className={cn(reply.body.trim() !== "" && "mt-2")}>
              {reply.map === undefined ? (
                <Diagram source={reply.diagram} title="The agent's diagram" />
              ) : (
                <StateMachine
                  source={reply.diagram}
                  map={reply.map}
                  from={comment.anchor.kind === "plan" ? 0 : comment.anchor.commit}
                  title="The agent's state machine"
                />
              )}
            </div>
          )}
        </Turn>
      ))}
      {after}
      {answered || replying ? null : <WaitingFor comment={comment} />}
      {replying ? (
        <CommentBox
          className="mt-3 shadow-none"
          kind="ask"
          kinds={false}
          label="Reply"
          placeholder="Reply to the agent"
          draftKey={`reply|${comment.id}`}
          onCancel={() => setReplying(false)}
          actions={() => [
            { label: "Reply", primary: true, run: (d) => run(() => api.reply(comment.id, d.body)) },
          ]}
        />
      ) : (
        <div className="mt-2 flex gap-1">
          <Button variant="ghost" size="xs" onClick={() => setReplying(true)}>
            Reply
          </Button>
          <Button variant="ghost" size="xs" onClick={() => setLocallyResolved(comment.id, true)}>
            Resolve
          </Button>
        </div>
      )}
    </Card>
  );
}
