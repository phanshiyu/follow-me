// The one strip under the header that says what just happened: a commit of the draft and how it
// stands, a new plan version, and lines that moved to another commit.

import { CircleAlertIcon, LoaderCircleIcon, SparklesIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { announce } from "../lib/announce.ts";
import { api } from "../lib/api.ts";
import type { Move } from "../lib/draft.ts";
import type { FinishStatus } from "../lib/wire.ts";
import { scrollToCommit } from "../page.tsx";
import { useActions, useReviewSelect } from "../store.tsx";
import { glide } from "./Draft.tsx";
import { useOverlay } from "./overlay.ts";

const NONE: readonly Move[] = [];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** How a commit of the draft stands, as one sentence or two. */
function said(finish: FinishStatus): string {
  if (finish.state === "working") return `${finish.step}…`;
  if (finish.state === "failed") return `Not finished: ${finish.reason}.`;
  if (finish.messagesOnly === true) {
    return `No file changed, so ${finish.branch} got no new commit. ${finish.split} has your messages.`;
  }
  const branch =
    finish.commit === null
      ? `${finish.branch} already had the fixes`
      : `Committed on ${finish.branch}`;
  return `${branch}. ${finish.split} has ${plural(finish.commits, "commit")}.`;
}

function showMove(move: Move): void {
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
}

const STRIP =
  "banner-in flex min-h-8 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-border border-b bg-background px-4 py-1 text-ui";

/**
 * A plan that arrives, or a commit under way, pushes the page down. Moved lines alone lie over it,
 * so that a save moves nothing under the reader.
 */
export function NewsBar({ onCommit }: { onCommit: () => void }) {
  // Nothing is said of lines while the server is away or gone.
  const moved = useReviewSelect((view) =>
    view.reconnecting || view.ended ? NONE : view.shown.moved,
  );
  const arrived = useReviewSelect((view) => view.arrived);
  const finish = useReviewSelect((view) => view.finish);
  const { dismissArrived, run } = useActions();
  const [seenMoves, setSeenMoves] = useState<readonly Move[] | null>(null);
  const [seenFinish, setSeenFinish] = useState<string | null>(null);
  const moves = moved === seenMoves ? [] : moved;
  const key = finish === null ? null : JSON.stringify(finish);
  const commit = key === seenFinish ? null : finish;
  // A full stop only where something follows the version on the same line.
  const plan = arrived === null || moves.length === 0 ? arrived : `${arrived}.`;
  const news = commit !== null ? said(commit) : plan;
  const overlay = useRef<HTMLElement>(null);
  const over = news === null && moves.length > 0;
  useOverlay(overlay, over);
  // Said once when it arrives; the bar is not a live region, so it is not read twice.
  const spoken = commit === null || commit.state === "working" ? null : said(commit);
  useEffect(() => {
    if (spoken !== null) announce(spoken);
  }, [spoken]);
  useEffect(() => {
    if (arrived !== null) announce(`${arrived}. The page now shows the new version.`);
  }, [arrived]);
  if (news === null && moves.length === 0) return null;

  const dismiss = () => {
    setSeenMoves(moved);
    setSeenFinish(key);
    dismissArrived();
  };
  /**
   * Writes the split when only that is left, which commits nothing. Anything else opens the dialog,
   * with what was answered before, so the reader looks at the draft again.
   */
  const again = () => {
    if (commit?.state === "failed" && commit.split) void run(() => api.split());
    else onCommit();
  };
  const Icon =
    commit?.state === "working"
      ? LoaderCircleIcon
      : commit?.state === "failed"
        ? CircleAlertIcon
        : SparklesIcon;
  return (
    <section
      ref={overlay}
      aria-label={
        commit !== null ? "The commit" : arrived !== null ? "New plan version" : "Lines that moved"
      }
      className={over ? `${STRIP} absolute inset-x-0 top-full` : STRIP}
    >
      {news === null ? null : (
        <>
          <Icon
            aria-hidden
            className={
              commit?.state === "working"
                ? "size-3.5 shrink-0 text-violet-ink motion-safe:animate-spin"
                : commit?.state === "failed"
                  ? "size-3.5 shrink-0 text-vermilion"
                  : "size-3.5 shrink-0 text-violet-ink"
            }
          />
          <span className="min-w-0 font-serif text-[15px] italic [overflow-wrap:anywhere]">
            {news}
          </span>
        </>
      )}
      {moves.map((move) => (
        <span key={move.commit} className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate font-serif text-[15px] italic" title={move.title}>
            {plural(move.lines.length, "line")} {move.lines.length === 1 ? "is" : "are"} now in
            commit {move.commit + 1}.
          </span>
          <Button variant="text" size="xs" onClick={() => showMove(move)}>
            Show
          </Button>
        </span>
      ))}
      {commit?.state === "failed" ? (
        <Button variant="outline" size="xs" onClick={again}>
          Try again
        </Button>
      ) : null}
      {commit?.state === "working" ? null : (
        <Button variant="text" size="xs" onClick={dismiss}>
          Got it
        </Button>
      )}
    </section>
  );
}
