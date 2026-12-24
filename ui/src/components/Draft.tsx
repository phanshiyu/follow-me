// What the page says about the working draft: how much of it there is, which files hold it, what
// is only named, and where the latest save landed when that is off screen.

import { ArrowDownIcon, ArrowUpIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "../lib/api.ts";
import { composeComment, type Draft } from "../lib/compose.ts";
import type { Move } from "../lib/draft.ts";
import { sameList } from "../lib/external.ts";
import { homeless, type Lost, pickedIn } from "../lib/homeless.ts";
import { listDrafts } from "../lib/storage.ts";
import { ago } from "../lib/time.ts";
import { useNow } from "../lib/useNow.ts";
import type { DraftName } from "../lib/wire.ts";
import { chromePx, scrollToCommit, usePageActions, usePageSelect } from "../page.tsx";
import { answersOf, useActions, useReviewSelect } from "../store.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { Tip } from "./Gate.tsx";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** On a file's bar: it holds saved lines that no commit has, and when they last changed. */
export function DraftChip({ at }: { at: number }) {
  const now = useNow();
  return (
    <span className="draft-chip">
      draft<span className="max-sm:hidden">, saved {ago(at, now)}</span>
    </span>
  );
}

/** In the header: how many lines are drafted, or that the page has stopped following the tree. */
export function DraftPill() {
  const total = useReviewSelect((view) => view.shown.total);
  const paused = useReviewSelect((view) =>
    view.shown.draft?.state === "paused" ? (view.shown.draft.reason ?? "") : null,
  );
  if (paused === null && total === 0) return null;
  return (
    <Tip
      tip={
        paused === null
          ? "Saved in your working tree and not committed yet. Rows with a dotted edge."
          : `The page shows what it last read: ${paused}.`
      }
    >
      <span role="status" aria-label="Working draft" className="draft-chip">
        {paused === null ? (
          <>
            {total} draft<span className="max-lg:sr-only">{total === 1 ? " line" : " lines"}</span>
          </>
        ) : (
          <>
            <span className="max-lg:sr-only">draft </span>paused
          </>
        )}
      </span>
    </Tip>
  );
}

const WHY: Readonly<Record<DraftName["why"], string>> = {
  untracked: "not tracked by git",
  secret: "looks like it holds a secret",
  binary: "binary",
  "too-big": "too large to show",
  link: "a link",
  special: "not a plain file",
  filtered: "under a git filter",
  unreadable: "could not be read",
  "not-shown": "no lines to show",
  mode: "executable bit changed",
  removed: "removed from git, kept on disk",
  submodule: "submodule at another commit",
};

/** Files of the working tree that are named and never shown. */
export function DraftNames() {
  const names = useReviewSelect((view) => view.shown.draft?.names ?? NONE, sameList);
  const more = useReviewSelect((view) => view.shown.draft?.more ?? 0);
  if (names.length === 0) return null;
  return (
    <section aria-label="Files named only" className="max-w-[760px] space-y-1">
      <p className="meta text-muted-foreground">Named only, their lines are not shown</p>
      <ul className="space-y-0.5 text-ui">
        {names.map((name) => (
          <li key={`${name.path}|${name.why}`} className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 truncate font-mono text-[13px]" title={name.path}>
              {name.path}
            </span>
            <span className="shrink-0 text-muted-foreground">{WHY[name.why]}</span>
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <p className="text-muted-foreground text-ui">and {plural(more, "more")}</p>
      ) : null}
    </section>
  );
}

const NONE: readonly DraftName[] = [];

/** The names on their own, when no line is waiting for a commit. */
export function UncommittedNames() {
  const alone = useReviewSelect(
    (view) => view.shown.unplaced === null && (view.shown.draft?.names.length ?? 0) > 0,
  );
  if (!alone) return null;
  return (
    <section aria-labelledby="not-committed" className="space-y-3 pb-6">
      <h2 id="not-committed" className="font-medium font-serif text-chapter">
        Not in a commit yet
      </h2>
      <DraftNames />
    </section>
  );
}

/** The rows the latest save changed, as they sit on the page. */
const landed = () => [...document.querySelectorAll("[data-fresh]")];

/** How far an element is above or below what the reader sees: 0 when it is on screen. */
function away(element: Element): number {
  // A row in a commit skipped off screen has no box of its own; its section does.
  let box = element.getBoundingClientRect();
  if (box.height === 0) box = element.closest("section")?.getBoundingClientRect() ?? box;
  if (box.bottom <= chromePx()) return box.bottom - chromePx();
  return box.top >= window.innerHeight ? box.top - window.innerHeight + 1 : 0;
}

/** The changed row closest to what is on screen, and how far from it. */
function closest(): { element: Element; by: number } | null {
  const places = landed().map((element) => ({ element, by: away(element) }));
  return places.sort((a, b) => Math.abs(a.by) - Math.abs(b.by))[0] ?? null;
}

const glide = (element: Element | null | undefined) => {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element?.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
};

/**
 * A quiet way to a change that landed off screen. The page never moves the reader by itself; this
 * goes when they press it or bring the change into view.
 */
function ChangedElsewhere() {
  const rev = useReviewSelect((view) =>
    view.shown.fresh.size > 0 ? (view.shown.draft?.rev ?? null) : null,
  );
  const [where, setWhere] = useState<"above" | "below" | null>(null);
  const look = useCallback((onlyHide: boolean) => {
    const near = closest();
    const to = near === null || near.by === 0 ? null : near.by < 0 ? "above" : "below";
    setWhere((before) => (onlyHide && before === null ? null : to));
  }, []);
  useEffect(() => {
    // A change that is no longer on the page, as after a new plan, has nowhere to lead.
    if (rev === null) {
      setWhere(null);
      return;
    }
    const frame = requestAnimationFrame(() => look(false));
    const onScroll = () => look(true);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
    };
  }, [rev, look]);
  if (where === null || rev === null) return null;
  const Arrow = where === "above" ? ArrowUpIcon : ArrowDownIcon;
  return (
    <Button
      size="sm"
      variant="outline"
      className="banner-in pointer-events-auto self-center rounded-full bg-card shadow-sheet"
      // Keeps the caret where it is until the reader chooses to go.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        glide(closest()?.element);
        setWhere(null);
      }}
    >
      <Arrow aria-hidden />
      Changed {where}
    </Button>
  );
}

/**
 * Lines the reader had seen that are now in another commit, said under the header where they are
 * looking. The strip lies over the page, so it moves nothing and covers no box in the margin.
 */
export function MovedLines() {
  const moved = useReviewSelect((view) => view.shown.moved);
  const [dismissed, setDismissed] = useState<readonly Move[] | null>(null);
  if (moved.length === 0 || moved === dismissed) return null;
  const show = (move: Move) => {
    scrollToCommit(move.commit);
    const [line] = move.lines;
    requestAnimationFrame(() =>
      glide(
        line &&
          document.querySelector(
            `#commit-${move.commit + 1} [data-path="${CSS.escape(line.path)}"] [data-rid="${CSS.escape(line.id)}"]`,
          ),
      ),
    );
    setDismissed(moved);
  };
  return (
    <section
      aria-label="Lines that moved"
      className="banner-in absolute inset-x-0 top-full flex min-h-8 flex-wrap items-center justify-center gap-x-4 gap-y-1 border-border border-b bg-background px-4 py-1 text-ui"
    >
      {moved.map((move) => (
        <span key={move.commit} className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate font-serif text-[15px] italic">
            {plural(move.lines.length, "line")} now in commit {move.commit + 1} · {move.title}
          </span>
          <Button variant="text" size="xs" onClick={() => show(move)}>
            Show
          </Button>
        </span>
      ))}
      <button
        type="button"
        aria-label="Dismiss"
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={() => setDismissed(moved)}
      >
        <XIcon aria-hidden className="size-3.5" />
      </button>
    </section>
  );
}

/** How long after a change the boxes it closed have written their words down. */
const STORED_MS = 400;

/** The stored words nothing on the page offers back, looked for after each change. */
function useLost(): Lost[] {
  const shown = useReviewSelect((view) => view.shown);
  const cards = useReviewSelect(
    (view) => answersOf(view.state).map((card) => String(card.id)),
    sameList,
  );
  const open = usePageSelect((data) => data.pick?.origin ?? null);
  const [found, setFound] = useState<Lost[]>([]);
  useEffect(() => {
    const look = () => {
      const keys = listDrafts().flatMap(({ key }) => (key === `pick|${open}` ? [] : key));
      setFound(homeless(keys, shown, new Set(cards)));
    };
    const timer = setTimeout(look, STORED_MS);
    return () => clearTimeout(timer);
  }, [shown, cards, open]);
  return found;
}

/**
 * Words whose place is gone: the box that was open, and any left behind earlier. They stay where
 * the reader is looking, to send about the branch or to discard.
 */
function LostWords() {
  const pick = usePageSelect((data) => (data.pick?.orphan ? data.pick : null));
  const kind = usePageSelect((data) => data.box?.kind ?? "ask");
  const { setPick } = usePageActions();
  const { run } = useActions();
  const lost = useLost();
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const post = (path: string | null) => (draft: Draft) =>
    run(() =>
      api.comment(
        composeComment(
          { kind: "plan" },
          { commitMessage: "", path: null },
          {
            ...draft,
            body: path === null ? draft.body : `About \`${path}\`: ${draft.body}`,
          },
        ),
      ),
    );
  const box = (key: string, label: string, path: string | null, close: () => void) => (
    <CommentBox
      key={key}
      className="pointer-events-auto shadow-sheet"
      kind={kind}
      label={label}
      draftKey={key}
      calm
      onCancel={close}
      actions={(chosen) => [
        { label: chosen === "ask" ? "Send question" : "Send flag", primary: true, run: post(path) },
      ]}
    />
  );
  return (
    <>
      {pick === null
        ? null
        : box(
            `pick|${pick.origin}`,
            "Your words · the line was not found",
            pickedIn(pick.origin)?.path ?? null,
            () => setPick(null),
          )}
      {lost
        .filter((one) => !gone.has(one.key))
        .map((one) =>
          box(one.key, `Unsent words · the ${one.what} was not found`, one.path, () =>
            setGone((before) => new Set([...before, one.key])),
          ),
        )}
    </>
  );
}

/** What the draft has to say at the foot of the screen, over the page and moving nothing. */
export function DraftDock() {
  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-4 z-40 ml-auto flex max-h-[60vh] max-w-[420px] flex-col gap-2 overflow-y-auto">
      <ChangedElsewhere />
      <LostWords />
    </div>
  );
}
