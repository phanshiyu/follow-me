import { CheckIcon, EllipsisIcon, MoonIcon } from "lucide-react";
import {
  createContext,
  Fragment,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { api } from "../lib/api.ts";
import { storedComment } from "../lib/draft.ts";
import { figureTurn } from "../lib/drawings.ts";
import { flash } from "../lib/jump.ts";
import { useSeen } from "../lib/seen.ts";
import { ago, exactTime, timeOf } from "../lib/time.ts";
import { plainText } from "../lib/unread.ts";
import { useNow } from "../lib/useNow.ts";
import type { CodeRef, WireComment } from "../lib/wire.ts";
import { usePageActions, usePageSelect, useResolved } from "../page.tsx";
import { useActions, useAgent, useReviewSelect } from "../store.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { Conversation } from "./Conversation.tsx";
import { Diagram } from "./Diagram.tsx";
import { WriteButton } from "./Gate.tsx";
import { Markdown } from "./Markdown.tsx";
import { RefBody } from "./Refs.tsx";
import { SeverityChip } from "./Severity.tsx";
import { StateMachine } from "./StateMachine.tsx";

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

const SETTLE_MS = 1000;

/** What one open page has already shown, and when it opened. */
type Entrances = { readonly known: Set<string>; readonly since: number };
const EntranceContext = createContext<Entrances | null>(null);

/** Gives one review page its own memory of what it has shown, so nothing leaks between pages. */
export function EntranceProvider({ children }: { children: ReactNode }) {
  const [value] = useState<Entrances>(() => ({ known: new Set(), since: performance.now() }));
  return <EntranceContext value={value}>{children}</EntranceContext>;
}

/**
 * Whether something said should rise in as it appears: only what arrives once the page has
 * settled, and only the first time, so a resolve, a reopen or a scroll never replays it. Outside
 * a review page, nothing does.
 */
function useEntrance(id: string | undefined): boolean {
  const entrances = useContext(EntranceContext);
  const [enter] = useState(() => {
    if (id === undefined || entrances === null) return false;
    const fresh = performance.now() - entrances.since > SETTLE_MS && !entrances.known.has(id);
    entrances.known.add(id);
    return fresh;
  });
  return enter;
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
  const enter = useEntrance(threadId);
  return (
    <article
      ref={ref}
      aria-label={label}
      data-card
      data-open-thread={open ? "" : undefined}
      data-thread-id={threadId}
      className={cn(
        "my-2 ml-[var(--code-x,6rem)] max-w-[680px] max-sm:mx-0 rounded-[4px] border border-border bg-card px-3.5 pt-2.5 pb-3 font-sans text-sm text-card-foreground",
        enter && "rise-in",
        className,
      )}
    >
      {children}
    </article>
  );
}

export function Text({ children }: { children: string }) {
  return <p className="max-w-[72ch] whitespace-pre-wrap text-sm">{children}</p>;
}

/** The agent's words, in the serif: its own voice beside the reviewer's sans. */
export function AgentText({ children }: { children: string }) {
  return (
    <p className="voice-agent prose-fm prose-serif max-w-[72ch] whitespace-pre-wrap">
      <Ticked text={children} />
    </p>
  );
}

/**
 * Plain text with its `code spans` set as code, for the short notes (concerns, their summaries)
 * that are not full markdown. An unclosed backtick stays a backtick.
 */
export function Ticked({ text }: { text: string }) {
  let at = 0;
  return text.split(/(`[^`\n]+`)/).map((part) => {
    const from = at;
    at += part.length;
    return part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
      <code key={from}>{part.slice(1, -1)}</code>
    ) : (
      part
    );
  });
}

type Author = "agent" | "reviewer";

/** The agent signs in violet ink; the reviewer signs plainly. No avatars. */
export function Signature({ author }: { author: Author }) {
  if (author === "reviewer") return <span className="font-semibold text-foreground">You</span>;
  return <span className="font-semibold text-violet-ink">Agent</span>;
}

/** The dot between a byline's parts, heard as nothing. */
export const Dot = () => (
  <span aria-hidden className="text-muted-foreground">
    ·
  </span>
);

/** One more part of a byline, kept with its dot so a wrap never leaves the dot behind. */
export const Part = ({ children }: { children: ReactNode }) => (
  <span className="flex items-center gap-x-1.5">
    <Dot />
    {children}
  </span>
);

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
  edited,
  fresh = false,
  children,
  menu,
}: {
  author: Author;
  /** "asked", "flagged", "in v2 · Deferred". */
  verb?: string;
  at?: string;
  /** When the words were last changed, for an "edited" mark. */
  edited?: string;
  fresh?: boolean;
  /** Further parts of the byline, each a Part. */
  children?: ReactNode;
  /** The head's ⋯, which keeps its corner however the byline wraps. */
  menu?: ReactNode;
}) {
  const editedMs = edited === undefined ? null : timeOf(edited);
  return (
    <div className="meta mb-1.5 flex items-start gap-x-1.5 text-muted-foreground">
      <div className="flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
        <Signature author={author} />
        {verb === undefined ? null : (
          <Part>
            <span>{verb}</span>
          </Part>
        )}
        {at === undefined ? null : (
          <Part>
            <When at={at} />
          </Part>
        )}
        {editedMs === null ? null : (
          <Part>
            <span title={`Edited ${exactTime(editedMs)}`}>edited</span>
          </Part>
        )}
        {children}
        {fresh ? (
          <span className="ml-0.5 flex items-center gap-1 font-semibold text-violet-ink">
            <span aria-hidden className="size-1.5 rounded-full bg-violet-ink" />
            New
          </span>
        ) : null}
      </div>
      {menu}
    </div>
  );
}

/**
 * Whether the agent's turn behind this unread key is new to the reader. It marks itself read once
 * it is on screen, with one soft violet flash so the eye finds what just arrived.
 */
function useFresh(notice: string | null) {
  const { markSeen } = useActions();
  const fresh = useReviewSelect(
    (view) => notice !== null && view.unread.some((n) => n.key === notice),
  );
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
 * One turn under the opening words. The agent's carry a violet line, the reviewer's a grey one. A
 * turn by whoever spoke just before joins it: one line down both, and no second byline.
 */
export function Turn({
  author,
  verb,
  at,
  notice = null,
  joined = false,
  children,
}: {
  author: Author;
  verb?: string;
  at?: string;
  /** The unread key this turn clears, such as "reply:r_x". */
  notice?: string | null;
  joined?: boolean;
  children: ReactNode;
}) {
  const { fresh, ref } = useFresh(notice);
  const enter = useEntrance(notice ?? undefined);
  return (
    <div
      ref={ref}
      data-turn={author}
      // A joined turn says when it was said on hover, having no byline to say it in.
      title={joined && at !== undefined ? exactTime(timeOf(at) ?? 0) : undefined}
      className={cn(
        "border-l-2 py-0.5 pl-3",
        joined ? "pt-2" : "mt-3",
        enter && "rise-in",
        author === "agent" ? "border-[var(--ref-violet)]" : "border-border",
      )}
    >
      {joined && !fresh ? (
        <span className="sr-only">{author === "agent" ? "Agent" : "You"}: </span>
      ) : (
        <TurnHead author={author} verb={verb} at={at} fresh={fresh} />
      )}
      {children}
    </div>
  );
}

const QUIET_MS = 5 * 60_000;
const WAITING_LINE =
  "mt-3 flex items-start gap-1.5 font-serif text-entry text-muted-foreground italic leading-5";

/**
 * What the reviewer waits on after their turn. With a listening agent the answer is coming; with
 * none, it comes the next time the agent runs follow-me. A server that does not say gets five
 * minutes of plain waiting first.
 */
export function WaitingLine({
  since,
  drawing = false,
}: {
  since: string | null;
  /** The reviewer asked for a diagram, so what comes is a drawing. */
  drawing?: boolean;
}) {
  const agent = useAgent();
  const now = useNow();
  const sent = since === null ? null : timeOf(since);
  const quiet = sent !== null && now - sent > QUIET_MS;
  const away = agent === null ? quiet : !agent.listening;
  return (
    <p role="status" data-waiting={away ? "away" : "listening"} className={WAITING_LINE}>
      {away ? (
        <>
          <MoonIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {agent?.rested
              ? "Your agent stopped listening after a long quiet spell. Ask it to pick this up."
              : `${agent === null ? "No reply yet. " : ""}Waiting for your agent to run follow-me.`}
          </span>
        </>
      ) : (
        <>
          <span aria-hidden className="mt-[7px] size-1.5 shrink-0 rounded-full bg-violet-ink" />
          {/* The header says whether it is listening. */}
          <span className="shimmer [--shimmer-color:oklch(from_currentColor_l_c_h/0.6)]">
            {drawing ? "Waiting for the drawing" : "Waiting for the agent"}
          </span>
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
  return since === null ? null : <WaitingLine since={since} drawing={comment.draw === true} />;
}

/**
 * That an agent has been handed this thread. It sits at the end of the actions row, which is there
 * already, so its arrival moves nothing. Whoever picked it up may be gone since, so then it says
 * that too: the mark alone must not promise an answer.
 */
function PickedUp({ id }: { id: string }) {
  // Null while the thread is not picked up, so presence changes render only the marks on show.
  const agent = useReviewSelect((view) => {
    if (!view.pickedUp.has(id)) return null;
    if (view.agent === null || view.agent.listening) return "here";
    return view.agent.rested ? "rested" : "away";
  });
  if (agent === null) return null;
  return (
    <span
      role="status"
      data-picked-up={agent}
      title={GONE[agent]}
      className="meta ml-auto flex min-w-0 items-center gap-1 self-center text-muted-foreground"
    >
      <CheckIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{agent === "here" ? "Picked up" : "Picked up · agent away"}</span>
    </span>
  );
}

const GONE = {
  here: undefined,
  away: "Waiting for your agent to run follow-me.",
  rested: "Your agent stopped listening after a long quiet spell. Ask it to pick this up.",
} as const;

/** "Resolve" the same everywhere: a quiet button with a check. */
export function ResolveButton({ onClick }: { onClick: () => void }) {
  return (
    <WriteButton variant="text" size="xs" onClick={onClick}>
      <CheckIcon aria-hidden />
      Resolve
    </WriteButton>
  );
}

/** A resolved thread folded to one line: its first words, how long it ran, and Reopen. */
export function ResolvedRow({
  label,
  threadId,
  text,
  replies,
  onReopen,
  className,
}: {
  label: string;
  threadId?: string;
  text: string;
  replies: number;
  onReopen: () => void;
  className?: string;
}) {
  return (
    <Card
      label={label}
      threadId={threadId}
      className={cn(
        "flex items-baseline gap-2 border-transparent bg-transparent py-1.5 text-muted-foreground",
        className,
      )}
    >
      <CheckIcon aria-hidden className="size-3.5 shrink-0 translate-y-0.5 text-add" />
      <span className="min-w-0 truncate font-serif text-[15px] italic">
        Resolved — {plainText(firstLine(text))}
        {replies === 0 ? "" : ` · ${replies} ${replies === 1 ? "reply" : "replies"}`}
      </span>
      <WriteButton variant="text" size="xs" className="ml-auto" onClick={onReopen}>
        Reopen
      </WriteButton>
    </Card>
  );
}

/** ⋯ on the reviewer's own words: Edit or Delete. */
function OwnMenu({ onEdit, onDelete }: { onEdit: () => void; onDelete: () => void }) {
  // The choice runs once the menu has closed and let go of focus, so the edit box or the
  // confirmation can take it instead of ⋯ getting it back.
  const pending = useRef<(() => void) | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          // A finger's size on a phone, drawn back so the byline keeps its height.
          className="shrink-0 max-sm:-my-2.5 max-sm:-mr-2.5 max-sm:size-11"
          aria-label="Your comment"
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-36"
        onCloseAutoFocus={(event) => {
          const chosen = pending.current;
          pending.current = null;
          if (chosen === null) return;
          event.preventDefault();
          chosen();
        }}
      >
        <DropdownMenuItem onSelect={() => (pending.current = onEdit)}>Edit</DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={() => (pending.current = onDelete)}>
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Asks once before deleting the reviewer's words, which the agent may already have read. */
function ConfirmDelete({
  what,
  onCancel,
  onDelete,
}: {
  what: string;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <fieldset className="mt-3 flex flex-wrap items-center gap-2 border-vermilion border-l-2 py-1 pl-3 text-sm">
      <legend className="sr-only">Delete this {what}</legend>
      <span>
        Delete this {what}?{" "}
        <span className="text-muted-foreground">Your agent may already have seen it.</span>
      </span>
      <span className="ml-auto flex gap-4">
        <Button ref={cancel} variant="text" size="xs" onClick={onCancel}>
          Cancel
        </Button>
        <WriteButton variant="ink" size="xs" className="text-vermilion" onClick={onDelete}>
          Delete
        </WriteButton>
      </span>
    </fieldset>
  );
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
  if (author !== "agent")
    return (
      <div className="voice-reviewer">
        <Markdown text={text} />
      </div>
    );
  return (
    <div className="voice-agent">
      {refs === undefined || refs.length === 0 ? (
        <Markdown text={text} />
      ) : (
        <RefBody id={id} text={text} refs={refs} own={own} />
      )}
    </div>
  );
}

function verbOf(comment: WireComment): string | undefined {
  if (comment.author === "agent") return undefined;
  if (comment.draw === true) return "asked for a diagram";
  return comment.kind === "question" ? "asked" : "flagged";
}

/**
 * Notices about this thread that no single turn clears, such as a new plan version that moved it:
 * read once the card itself is on screen.
 */
function useCardSeen(id: string, turns: ReadonlySet<string>) {
  const { markSeen } = useActions();
  const joined = useReviewSelect((view) =>
    view.unread
      .filter((n) => n.thread === id && !turns.has(n.key))
      .map((n) => n.key)
      .join("\n"),
  );
  const ref = useRef<HTMLElement>(null);
  const seen = useCallback(() => markSeen(joined.split("\n")), [joined, markSeen]);
  useSeen(ref, joined !== "", seen);
  return ref;
}

/**
 * A thread's turns, capped in height and scrolling inside themselves, except the newest one with a
 * drawing or a table, which stands between them whole: what came before scrolls above it and what
 * came after below it, each under the same cap.
 */
function Turns({ turns, figure }: { turns: readonly ReactNode[]; figure: number | null }) {
  if (figure === null) return <Conversation>{turns}</Conversation>;
  const before = turns.slice(0, figure);
  const after = turns.slice(figure + 1).filter((turn) => turn !== undefined && turn !== null);
  return (
    <>
      {before.length === 0 ? null : <Conversation key="before">{before}</Conversation>}
      {turns[figure]}
      {after.length === 0 ? null : <Conversation key="after">{after}</Conversation>}
    </>
  );
}

/**
 * The opening words stay out of the capped scroller, so what scrolls under the byline is never
 * taken for the words of whoever opened the thread.
 */
function Talk({ turns, figure }: { turns: readonly ReactNode[]; figure: number | null }) {
  if (figure === 0) return <Turns turns={turns} figure={figure} />;
  return (
    <>
      {turns[0]}
      <Turns turns={turns.slice(1)} figure={figure === null ? null : figure - 1} />
    </>
  );
}

/**
 * A thread inline under its lines: who opened it, the conversation (the opening words and the
 * replies, see Turns), and Reply and Resolve, which stay outside the cap.
 */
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
  const { run } = useActions();
  const resolved = useResolved();
  // Open in the page's store: a save can move the thread to another row, which remounts it.
  const { setLocallyResolved, setOpenBox } = usePageActions();
  const replying = usePageSelect((data) => data.boxes.has(`reply|${comment.id}`));
  const editing = usePageSelect((data) => data.boxes.has(`edit|${comment.id}`));
  const setReplying = (on: boolean) => setOpenBox(`reply|${comment.id}`, on);
  const setEditing = (on: boolean) => setOpenBox(`edit|${comment.id}`, on);
  const [deleting, setDeleting] = useState(false);
  // The server takes resolves of any thread; a mark this browser kept before that goes too.
  const resolve = (on: boolean) => {
    if (!on) setLocallyResolved(comment.id, false);
    return run(() => api.resolve(comment.id, on));
  };
  const what = comment.kind === "question" ? "question" : "flag";
  const own = comment.anchor.kind === "plan" ? null : comment.anchor.commit;
  const author = comment.author ?? "reviewer";
  const opening = author === "agent" ? `explain:${comment.id}` : null;
  const turns = new Set([
    ...(opening === null ? [] : [opening]),
    ...(comment.replies ?? []).map((r) => `reply:${r.id}`),
  ]);
  const cardRef = useCardSeen(comment.id, turns);
  const latest = (comment.replies ?? []).findLast((r) => r.diagram !== undefined)?.id;
  const { fresh: openingFresh, ref: openingRef } = useFresh(opening);
  // Only words said on this version can change: earlier ones are part of a finished review.
  const written = useReviewSelect((view) => view.state.comments.some((c) => c.id === comment.id));
  const mine = author === "reviewer" && written;
  if (resolved.has(comment.id)) {
    return (
      <ResolvedRow
        label="Resolved thread"
        threadId={comment.id}
        text={comment.body.trim() || (comment.draw === true ? "Diagram request" : "")}
        replies={comment.replies?.length ?? 0}
        onReopen={() => void resolve(false)}
        className={className}
      />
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
      <TurnHead
        author={author}
        verb={verbOf(comment)}
        at={comment.createdAt}
        edited={comment.editedAt}
        fresh={openingFresh}
        menu={
          mine && !editing ? (
            <OwnMenu
              onEdit={() => {
                setDeleting(false);
                setEditing(true);
              }}
              onDelete={() => setDeleting(true)}
            />
          ) : null
        }
      >
        {comment.severity === undefined ? null : (
          <Part>
            <SeverityChip severity={comment.severity} />
          </Part>
        )}
        {chip === undefined ? null : <Part>{chip}</Part>}
        {comment.shifted ? (
          <span className="draft-chip" title="The lines this was about were edited or removed">
            code changed
          </span>
        ) : null}
      </TurnHead>
      <Talk
        figure={figureTurn(comment)}
        turns={[
          <Fragment key="opening">
            <div ref={openingRef} data-turn={author} className="rounded-md">
              {editing ? (
                <CommentBox
                  className="mt-2"
                  bare
                  kind={comment.kind === "question" ? "ask" : "flag"}
                  kinds={false}
                  label={`Edit your ${what}`}
                  initialBody={comment.body}
                  draftKey={`edit|${comment.id}`}
                  onCancel={() => setEditing(false)}
                  actions={() => [
                    {
                      label: "Save",
                      primary: true,
                      run: (d) =>
                        run(() => api.update({ ...storedComment(comment), body: d.body })),
                    },
                  ]}
                />
              ) : (
                <Body
                  author={author}
                  text={comment.body}
                  refs={comment.refs}
                  id={comment.id}
                  own={own}
                />
              )}
              {comment.diagram === undefined ? null : (
                <div className={cn(comment.body.trim() !== "" && "mt-2")}>
                  <Diagram source={comment.diagram} title="The agent's diagram" />
                </div>
              )}
            </div>
            {extra}
          </Fragment>,
          ...(comment.replies ?? []).map((reply, i) => (
            <Turn
              key={reply.id}
              joined={reply.author === (comment.replies?.[i - 1]?.author ?? author)}
              author={reply.author}
              at={reply.createdAt}
              notice={reply.author === "agent" ? `reply:${reply.id}` : null}
            >
              <Body
                author={reply.author}
                text={reply.body}
                refs={reply.refs}
                id={reply.id}
                own={own}
              />
              {reply.diagram === undefined ? null : reply.id === latest ? (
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
              ) : (
                // Only the latest drawing takes the full width; an earlier one waits a click away.
                <details className="mt-2">
                  <summary className="meta cursor-pointer text-muted-foreground">
                    Earlier drawing
                  </summary>
                  <div className="mt-2">
                    <Diagram source={reply.diagram} title="An earlier diagram" />
                  </div>
                </details>
              )}
            </Turn>
          )),
          after,
        ]}
      />
      {answered || replying ? null : <WaitingFor comment={comment} />}
      {deleting ? (
        <ConfirmDelete
          what={what}
          onCancel={() => setDeleting(false)}
          onDelete={() => void run(() => api.remove(comment.id))}
        />
      ) : replying ? (
        <CommentBox
          className="mt-3"
          bare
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
        <div data-actions className="mt-2.5 flex gap-4">
          <WriteButton variant="text" size="xs" onClick={() => setReplying(true)}>
            Reply
          </WriteButton>
          <ResolveButton onClick={() => void resolve(true)} />
          <PickedUp id={comment.id} />
        </div>
      )}
    </Card>
  );
}
