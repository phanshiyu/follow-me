import {
  ArrowDownIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  EllipsisIcon,
} from "lucide-react";
import {
  Fragment,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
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
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { cardsAt } from "../lib/answers.ts";
import { api } from "../lib/api.ts";
import { asText } from "../lib/bytes.ts";
import { bodyOf, type FileGroup, filesOf, noteOf, sectionLabel, titleOf } from "../lib/commit.ts";
import { type BoxKind, composeComment, type Draft } from "../lib/compose.ts";
import { fileKey } from "../lib/coverage.ts";
import { drawCommit, fullWidth } from "../lib/drawings.ts";
import { estimatedHeight } from "../lib/estimate.ts";
import { sameList } from "../lib/external.ts";
import { partsOf } from "../lib/messages.ts";
import { commitStats, ownersOf } from "../lib/rows.ts";
import { useScrollCheck } from "../lib/scrollCheck.ts";
import { badgesOf } from "../lib/stack.ts";
import { hasPerTest } from "../lib/stateMachine.ts";
import { chipOf, conventional, curly } from "../lib/title.ts";
import type { ProjectedCommit, Unit, UnitId, UnitRef } from "../lib/wire.ts";
import {
  chromePx,
  isFileViewedIn,
  isRevealedIn,
  isViewedIn,
  RUNNING_HEAD_PX,
  useCoverage,
  usePageActions,
  usePageSelect,
  useResolved,
} from "../page.tsx";
import {
  answersOf,
  derivedOf,
  placementsOf,
  useActions,
  useCommitKey,
  useReviewNow,
  useReviewSelect,
} from "../store.tsx";
import { AnswerCard, ConcernCard } from "./Cards.tsx";
import { CarriedCard } from "./Carried.tsx";
import { Check } from "./Check.tsx";
import { FileCheck } from "./Checks.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { CommitCoverage, FileCoverage, FileStale } from "./Coverage.tsx";
import { Diagram } from "./Diagram.tsx";
import { DraftChip, DraftNames } from "./Draft.tsx";
import { Drawings, useAskDrawing } from "./Drawings.tsx";
import { boxActions, Hunk } from "./Hunk.tsx";
import { Manuscript, MarginMode, MarginNote, MarginSpan, useInMargin } from "./Margin.tsx";
import { Markdown } from "./Markdown.tsx";
import { MessageRow } from "./Message.tsx";
import { PER_TEST_ASK } from "./NotDriven.tsx";
import { Dot, Signature, ThreadCard } from "./Thread.tsx";

const EXECUTABLE = "100755";

/** Where in `raw`, the message as written, a click on its drawn words fell; null when not found. */
function inSource(element: HTMLElement, raw: string, x: number, y: number): number | null {
  // A browser without it puts the cursor at the end, as the key does.
  const caret = document.caretPositionFromPoint?.(x, y);
  const word = caret?.offsetNode.textContent ?? "";
  const words = word.trim();
  if (!caret || words === "" || !element.contains(caret.offsetNode)) return null;
  // The same words may stand earlier too, so as many of them are passed over in the source.
  const before = document.createRange();
  before.selectNodeContents(element);
  before.setEnd(caret.offsetNode, 0);
  let found = -1;
  for (let left = before.toString().split(words).length; left > 0; left--) {
    found = raw.indexOf(words, found + 1);
    if (found < 0) return null;
  }
  return found + Math.max(caret.offset - word.indexOf(words), 0);
}

/**
 * A click on the message's words edits them; a selection, a link or a diagram is left alone. A
 * listener of the element's own: it is a pointer's short way to Edit, which is a button, so the
 * words are no control to the keyboard or a screen reader.
 */
function useClickToEdit(
  own: boolean,
  edit: (element: HTMLElement, x: number, y: number) => void,
): (element: HTMLElement | null) => void {
  const latest = useRef(edit);
  latest.current = edit;
  return useCallback(
    (element: HTMLElement | null) => {
      if (element === null || !own) return;
      const onClick = (event: globalThis.MouseEvent) => {
        const on = event.target;
        if (on instanceof Element && on.closest("a, button, svg, figure, summary") !== null) return;
        if (window.getSelection()?.isCollapsed === false) return;
        latest.current(element, event.clientX, event.clientY);
      };
      element.addEventListener("click", onClick);
      return () => element.removeEventListener("click", onClick);
    },
    [own],
  );
}

function describeUnit(unit: Exclude<Unit, { kind: "hunk" }>): string {
  if (unit.kind === "mode") {
    if (unit.to === EXECUTABLE) return "Made executable";
    if (unit.from === EXECUTABLE) return "No longer executable";
    return `Mode change ${unit.from} → ${unit.to}`;
  }
  const change = unit.before === null ? "added" : unit.after === null ? "deleted" : "changed";
  const what = {
    binary: "Binary file",
    symlink: "Symlink",
    gitlink: "Submodule",
    empty: "Empty file",
    typechange: "File type",
  }[unit.reason];
  return `${what} ${change}`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The agent's note in its own voice: a violet rule beside its mark and its words. */
function AgentNote({ children, small = false }: { children: string; small?: boolean }) {
  return (
    <aside
      aria-label="Agent's note"
      className={cn(
        "max-w-[66ch] border-[var(--ref-violet)] border-l-2 pl-3",
        small && "max-w-[72ch]",
      )}
    >
      <p className="meta mb-1 flex items-center gap-1.5 text-muted-foreground">
        <Signature author="agent" />
        <Dot />
        <span>{small ? "on this hunk" : "on this commit"}</span>
      </p>
      <p className="voice-agent whitespace-pre-wrap">{curly(children)}</p>
    </aside>
  );
}

/** Lines a file adds and removes in one commit. */
function fileStats(
  file: FileGroup,
  commit: number,
  owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>,
): { readonly added: number; readonly removed: number } {
  let added = 0;
  let removed = 0;
  for (const { unit } of file.parts) {
    if (unit.kind !== "hunk") continue;
    const own = ownersOf(unit, owners);
    for (const line of unit.body) {
      if (line.op === " " || own[line.change] !== commit) continue;
      if (line.op === "+") added += 1;
      else removed += 1;
    }
  }
  return { added, removed };
}

function Stats({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null;
  return (
    <span className="shrink-0 font-medium font-sans text-ui not-italic tabular-nums">
      {added > 0 ? <span className="text-add">+{added}</span> : null}
      {added > 0 && removed > 0 ? " " : null}
      {removed > 0 ? <span className="text-del">−{removed}</span> : null}
    </span>
  );
}

/** The counts after "1 file", with their dot; nothing for a commit that adds and removes no line. */
function Counted({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null;
  return (
    <>
      {" · "}
      <Stats added={added} removed={removed} />
    </>
  );
}

/**
 * A path in mono: the directory muted, the file's own name in ink. A long one gives up the end of
 * its folder, never the name.
 */
function FilePath({ path: bytes }: { path: string }) {
  const path = asText(bytes);
  const cut = path.lastIndexOf("/") + 1;
  return (
    <span className="flex min-w-0 font-mono text-[13px]" title={path}>
      <span className="min-w-0 truncate text-muted-foreground">{path.slice(0, cut)}</span>
      <span className="max-w-full shrink-0 truncate font-medium text-foreground">
        {path.slice(cut)}
      </span>
    </span>
  );
}

/** A window too short to give a fifth of itself to sticky bars lets them scroll away. */
const SHORT = "[@media(max-height:499px)]:static";

/**
 * The chapter's Read box and ⋯, which stay under the page header while the chapter is read. They
 * share their row with the file bar stuck there, so the two cost one row between them. While a bar
 * is in the row it is the row's ground, and only the controls keep their own (see index.css).
 */
function RunningHead({
  heading,
  children,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  const [stuck, setStuck] = useState(false);
  useScrollCheck(
    useCallback(() => {
      const element = heading.current;
      if (element !== null)
        setStuck(element.getBoundingClientRect().bottom < chromePx() + RUNNING_HEAD_PX);
    }, [heading]),
  );
  return (
    <div
      data-running-head
      data-stuck={stuck ? "" : undefined}
      className={cn(
        "pointer-events-none sticky top-[var(--chrome-h,3.25rem)] z-20 flex h-9 items-center justify-end border-b border-transparent",
        stuck && "border-border bg-background",
        SHORT,
      )}
    >
      <div className="pointer-events-auto flex h-full items-center gap-1 bg-background pl-2">
        {children}
      </div>
    </div>
  );
}

/**
 * A file's bar, sticky under the page header so a long file never loses its name. In the row under
 * the header it draws a hairline, takes the margin's width too, so nothing slides past beside it,
 * and leaves its right end to the running head's controls.
 */
function FileBar({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  /** Any part of the bar is in that row: stuck there, arriving from below or leaving. */
  const [inRow, setInRow] = useState(false);
  useScrollCheck(
    useCallback(() => {
      const element = ref.current;
      // A bar in a commit skipped off screen is not asked where it is, which would draw it.
      if (element?.checkVisibility({ contentVisibilityAuto: true }) !== true) return;
      const box = element.getBoundingClientRect();
      const row = chromePx();
      setInRow(window.scrollY > 0 && box.top < row + RUNNING_HEAD_PX && box.bottom > row);
    }, []),
  );
  return (
    <div
      ref={ref}
      data-file-head
      data-stuck={inRow ? "" : undefined}
      className={cn(
        // Over the coverage marks, which are at 10; the commit's body is its own stacking layer,
        // so the running head is above all of it whatever is said here.
        "group/file sticky top-[var(--chrome-h,3.25rem)] z-[15] flex h-9 items-center gap-2 border-b border-transparent text-ui",
        inRow && "border-border bg-background pr-32 max-sm:pr-28",
        SHORT,
      )}
    >
      {children}
    </div>
  );
}

function CopyPath({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={copied ? `Copied ${asText(path)}` : `Copy path ${asText(path)}`}
      title={copied ? "Copied" : "Copy path"}
      // Shown while the bar is in use; a screen with no pointer to hover always shows it.
      className="text-muted-foreground opacity-0 focus-visible:opacity-100 group-hover/file:opacity-100 [@media(hover:none)]:opacity-100"
      onClick={() => {
        void navigator.clipboard.writeText(asText(path)).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

/** Whether a state machine drawn on this commit is marked from a run without per-test detail. */
function usePerTestMissing(commit: number): boolean {
  return useReviewSelect((view) => {
    if (view.coverage === null || hasPerTest(view.coverage)) return false;
    const here = [
      ...view.state.comments.filter((c) => c.anchor.kind !== "plan" && c.anchor.commit === commit),
      ...placementsOf(view.state)
        .filter((p) => p.commit === commit)
        .map((p) => p.comment),
    ];
    return (
      !here.some((c) => c.body === PER_TEST_ASK) &&
      here.some((c) => (c.replies ?? []).some((r) => (r.map?.transitions?.length ?? 0) > 0))
    );
  });
}

/** The same units in the same files, so a save elsewhere leaves a section as it is. */
const sameFiles = (a: readonly FileGroup[], b: readonly FileGroup[]) =>
  a.length === b.length &&
  a.every((file, i) => {
    const other = b[i];
    return (
      other?.path === file.path &&
      other.parts.length === file.parts.length &&
      file.parts.every((p, k) => p.ref === other.parts[k]?.ref && p.unit === other.parts[k]?.unit)
    );
  });

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const CommitSection = memo(function CommitSection({ commit }: { commit: ProjectedCommit }) {
  const { run } = useActions();
  const now = useReviewNow();
  const files = useReviewSelect((view) => filesOf(commit, derivedOf(view.state).units), sameFiles);
  const stats = useReviewSelect((view) => {
    const { units, owners } = derivedOf(view.state);
    return commitStats(commit, units, owners);
  }, sameValue);
  /** Concerns about the commit as a whole, or about a file with no lines to pin them to. */
  const whole = useReviewSelect(
    (view) =>
      (commit.concerns ?? []).filter(
        (k) => k.unit === undefined || derivedOf(view.state).units.get(k.unit)?.kind !== "hunk",
      ),
    sameList,
  );
  const emptied = useReviewSelect((view) => view.shown.emptied.has(commit.index));
  const unplaced = useReviewSelect((view) => view.shown.unplaced === commit.index);
  const commitKey = useCommitKey(commit.index);
  const answers = useReviewSelect((view) => answersOf(view.state), sameValue);
  const askDrawing = useAskDrawing();
  const total = useReviewSelect((view) => view.state.commits.length);
  const split = useReviewSelect((view) => view.state.mode === "split");
  const over = useReviewSelect((view) => view.ended);
  const own = split && !over;
  /**
   * A click on the words presses Edit, which keeps the state of the message below this, and says
   * where in them the reader clicked.
   */
  const pressEdit = (field: "title" | "body") => (element: HTMLElement, x: number, y: number) => {
    const button = document.querySelector<HTMLElement>(
      `#commit-${commit.index + 1} [data-message-action="edit"]`,
    );
    const { title, body } = partsOf(commit.message);
    const at = inSource(element, field === "title" ? title : body, x, y);
    if (button && at !== null) button.dataset["caret"] = `${field}:${at}`;
    button?.click();
  };
  const titleClicks = useClickToEdit(own, pressEdit("title"));
  const bodyClicks = useClickToEdit(own, pressEdit("body"));
  const perTestMissing = usePerTestMissing(commit.index);
  const shownUnits = commit.refs.map((r) => r.unit);
  const [box, setBox] = useState<{ anchor: "message" | "position"; kind: BoxKind } | null>(null);
  /** The reader opened this Viewed commit, so its code eases in rather than appearing at once. */
  const [eased, setEased] = useState(false);
  const said = useReviewSelect(
    (view) =>
      view.state.comments.filter(
        (c) =>
          (c.anchor.kind === "message" || c.anchor.kind === "position") &&
          c.anchor.commit === commit.index &&
          !fullWidth(c, false),
      ),
    sameList,
  );
  const carried = useReviewSelect(
    (view) =>
      placementsOf(view.state).filter(
        (p) => p.commit === commit.index && p.unit === null && !fullWidth(p.comment, false),
      ),
    sameValue,
  );
  const talked = useReviewSelect(
    (view) =>
      view.state.comments.some(
        (c) => c.anchor.kind === "hunk" && c.anchor.commit === commit.index,
      ) || placementsOf(view.state).some((p) => p.commit === commit.index),
  );
  const resolved = useResolved();
  const ended = useReviewSelect((view) => view.ended);
  const open = useReviewSelect(
    (view) => badgesOf(commit, view.state.comments, view.state.concerns, resolved).open,
  );
  const post = (anchor: "message" | "position") => (draft: Draft) =>
    run(() =>
      api.comment(
        composeComment(
          { kind: anchor, commit: commit.index },
          { commitMessage: commit.message, path: null },
          draft,
        ),
      ),
    );
  const { setViewed, reveal, conceal } = usePageActions();
  const viewed = usePageSelect((data) => isViewedIn(data, commit));
  const revealed = usePageSelect((data) => isRevealedIn(data, commit.index));
  const collapsed = viewed && !revealed;
  const n = commit.index + 1;
  const label = `commit-${n}`;
  const title = titleOf(commit.message);
  const body = bodyOf(commit.message);
  const note = noteOf(commit);
  const last = commit.index === total - 1;
  const summary = [
    plural(files.length, "file"),
    ...(open > 0 ? [plural(open, "open thread")] : []),
  ];
  const commitCards = [
    ...cardsAt(answers, commit.index, null, shownUnits).map((card) => (
      <AnswerCard key={card.id} card={card} className="ml-0" />
    )),
    ...whole.map((concern) => <ConcernCard key={concern.id} concern={concern} className="ml-0" />),
    ...carried.map((placed) => (
      <CarriedCard key={placed.comment.id} placement={placed} className="ml-0" />
    )),
  ];
  // A chapter with nothing to say beside its code gives the code the margin's width too; a box
  // opened there stays inline, so picking a line never reflows the chapter.
  const marginOn = useInMargin();
  const hasNotes =
    note !== null ||
    commitCards.length > 0 ||
    said.length > 0 ||
    commit.refs.some((r) => (r.narration?.trim() ?? "") !== "") ||
    (commit.concerns ?? []).length > 0 ||
    shownUnits.some((u) => cardsAt(answers, commit.index, u, shownUnits).length > 0) ||
    talked;
  const heading = useRef<HTMLHeadingElement | null>(null);
  const titleRef = useCallback(
    (element: HTMLHeadingElement | null) => {
      heading.current = element;
      return titleClicks(element);
    },
    [titleClicks],
  );
  const parts = conventional(title);
  const titleRest = curly(parts === null ? title : parts.rest);
  const titlePrefix = parts === null ? "" : title.slice(0, title.length - parts.rest.length);
  // The section, then the type of a conventional title, when the commit has them.
  const kicker = [
    ...(unplaced ? ["Draft"] : []),
    ...(commit.section === undefined ? [] : [sectionLabel(commit.section)]),
    ...(parts === null ? [] : [chipOf(parts)]),
  ];
  const showAll = () => {
    setEased(true);
    for (const file of files) reveal(commit.index, file.path);
  };
  const hideAll = () => {
    setEased(false);
    for (const file of files) conceal(commit.index, file.path);
  };
  const askPerTest = () =>
    void post("message")({ body: PER_TEST_ASK, kind: "ask", severity: null });
  return (
    <section
      id={label}
      data-commit={commit.index}
      aria-labelledby={`commit-${n}-heading`}
      // The last section, with the finish card under it, fills the viewport so every commit can
      // scroll to the top. Folded away it has no code to scroll to.
      className={cn(
        "relative scroll-mt-[var(--chrome-h,3.25rem)]",
        !collapsed &&
          "last-of-type:min-h-[calc(100vh-var(--chrome-h,3.25rem)-var(--finish-h,0px))]",
        collapsed ? "pb-6" : "pb-4",
      )}
    >
      <RunningHead heading={heading}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`More on commit ${n}`}
              className="text-muted-foreground"
            >
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem onSelect={() => setBox({ anchor: "message", kind: "ask" })}>
              Comment on the message
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void askDrawing(drawCommit(commit))}>
              Draw this commit
            </DropdownMenuItem>
            {perTestMissing ? (
              <DropdownMenuItem onSelect={askPerTest}>Ask for per-test coverage</DropdownMenuItem>
            ) : null}
            {split ? (
              <DropdownMenuItem onSelect={() => setBox({ anchor: "position", kind: "flag" })}>
                Move this commit…
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <Check checked={viewed} onChange={(on) => setViewed(commit, on)} name={`Read commit ${n}`}>
          Read
        </Check>
      </RunningHead>
      {/* The running head's own row overlays this one, so Read sits level with the label. */}
      <header className="relative -mt-9 flex items-start gap-3 pt-2">
        <span
          aria-hidden
          data-folio
          className={cn(
            "hidden shrink-0 rounded-sm font-serif text-ochre italic oldstyle-nums folio:absolute folio:top-[22px] folio:right-[calc(100%+22px)] folio:block",
            // Two figures at the full size would reach the index's edge.
            n < 10 ? "text-folio" : "text-title",
            // Lines in no commit yet have no number to their name.
            unplaced && "folio:hidden",
          )}
        >
          {n}
        </span>
        <div data-message-column className="relative min-w-0 flex-1">
          <p className="meta flex h-5 items-center gap-2 overflow-hidden whitespace-nowrap pr-36 text-muted-foreground max-sm:pr-28">
            {/* Below the folio's width the number leads this line, so everything shares an edge. */}
            <span
              aria-hidden
              data-folio
              className="rounded-sm font-serif text-entry text-ochre-ink italic oldstyle-nums folio:hidden"
            >
              {n}
            </span>
            {kicker.map((part, i) => (
              <Fragment key={part}>
                <span className={cn(i === 0 && "folio:hidden")}>
                  <Dot />
                </span>
                <span>{part}</span>
              </Fragment>
            ))}
          </p>
          {/* Focus lands here when the page moves to this commit, so Tab carries on from it. */}
          <h2
            ref={titleRef}
            id={`commit-${n}-heading`}
            tabIndex={-1}
            className={cn(
              "mt-1 font-medium font-serif text-chapter text-foreground tracking-[-0.01em] outline-none [overflow-wrap:anywhere]",
              own && "cursor-text",
            )}
          >
            <span className="sr-only">{titlePrefix}</span>
            {titleRest}
          </h2>
          {viewed ? null : (
            // One line, so what appears on it never pushes the files down.
            <div
              data-message-line
              className="no-scrollbar -mx-1 -mb-1 mt-1 flex items-center gap-x-3 overflow-x-auto whitespace-nowrap p-1 text-muted-foreground text-ui"
            >
              <span className="tabular-nums">
                {summary[0]}
                <Counted added={stats.added} removed={stats.removed} />
              </span>
              <CommitCoverage commit={commit.index} />
              <MessageRow commit={commit} />
              {emptied ? <span className="draft-chip">emptied, will be dropped</span> : null}
            </div>
          )}
        </div>
      </header>
      {viewed ? (
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={collapsed ? undefined : `${label}-body`}
          onClick={collapsed ? showAll : hideAll}
          className="meta group mt-3 flex items-center gap-2 rounded-sm py-1 text-left text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
        >
          <CheckIcon aria-hidden className="size-3.5 text-add" />
          <span>
            <span className="sr-only">
              {collapsed ? "Show" : "Hide"} commit {n}:{" "}
            </span>
            {summary[0]}
            <Counted added={stats.added} removed={stats.removed} />
            {summary.slice(1).map((part) => ` · ${part}`)}
          </span>
          {collapsed ? (
            <ChevronRightIcon aria-hidden className="size-3.5" />
          ) : (
            <ChevronDownIcon aria-hidden className="size-3.5" />
          )}
        </button>
      ) : null}
      {collapsed ? null : (
        <div
          id={`${label}-body`}
          className={cn(
            "grid grid-cols-[minmax(0,1fr)] grid-rows-[1fr]",
            eased &&
              "motion-safe:transition-[grid-template-rows] motion-safe:duration-200 motion-safe:ease-out motion-safe:starting:grid-rows-[0fr]",
          )}
        >
          {/* clip, not hidden: hidden would make a scroller and unstick the file bars. */}
          <MarginMode on={marginOn && hasNotes}>
            <Manuscript
              className="min-h-0 min-w-0 space-y-4 overflow-clip pt-5"
              skippedHeight={(width, margin) =>
                estimatedHeight(commit, files, derivedOf(now().state).owners, width, margin)
              }
            >
              <div data-margin-block="opening" className="flex flex-col gap-4 empty:hidden">
                {body === "" ? null : (
                  <div
                    ref={bodyClicks}
                    data-margin-anchor
                    data-message-body
                    className={cn(
                      "prose-fm prose-serif max-w-[66ch] font-serif text-body text-foreground",
                      own && "cursor-text",
                    )}
                  >
                    <Markdown text={body} title={`Diagram in commit ${n}'s message`} />
                  </div>
                )}
                {note === null &&
                commitCards.length === 0 &&
                said.length === 0 &&
                box === null ? null : (
                  <MarginNote anchor="block" className="space-y-2">
                    {note === null ? null : <AgentNote>{note}</AgentNote>}
                    {commitCards}
                    {said.map((comment) => (
                      <ThreadCard key={comment.id} comment={comment} className="ml-0" />
                    ))}
                    {box === null ? null : (
                      <CommentBox
                        className="max-w-[760px]"
                        kind={box.kind}
                        label={
                          box.anchor === "message"
                            ? "Comment on the commit message"
                            : "Where should this commit go?"
                        }
                        onCancel={() => setBox(null)}
                        draftKey={`${box.anchor}|${commitKey}`}
                        actions={boxActions(post(box.anchor))}
                      />
                    )}
                  </MarginNote>
                )}
                {commit.diagram?.trim() ? (
                  <MarginSpan>
                    <Diagram source={commit.diagram} title={`Diagram of commit ${n}`} />
                  </MarginSpan>
                ) : null}
                <Drawings commit={commit} unit={null} />
              </div>
              {files.map((file) => (
                <FileBlock key={file.path} file={file} commit={commit} only={files.length === 1} />
              ))}
              {unplaced ? <DraftNames /> : null}
              {viewed ? null : (
                <EndOfCommit last={last} off={ended} onRead={() => setViewed(commit, true)} />
              )}
            </Manuscript>
          </MarginMode>
        </div>
      )}
    </section>
  );
});

/** One file's hunks in one commit, under a bar that stays in view. */
const FileBlock = memo(function FileBlock({
  file,
  commit,
  only,
}: {
  file: FileGroup;
  commit: ProjectedCommit;
  /** The commit's one file, whose counts are the chapter's, said just above. */
  only: boolean;
}) {
  const { setFileViewed } = usePageActions();
  const fileViewed = usePageSelect((data) => isFileViewedIn(data, commit, file.path));
  const revealed = usePageSelect((data) => isRevealedIn(data, commit.index, file.path));
  const tally = useCoverage()?.files.get(fileKey(commit.index, file.path));
  const own = useReviewSelect(
    (view) => fileStats(file, commit.index, derivedOf(view.state).owners),
    sameValue,
  );
  const draft = useReviewSelect((view) => view.shown.files.get(file.path), sameValue);
  const unitKeys = useReviewSelect(
    (view) => file.parts.map(({ unit }) => view.shown.keys.get(unit.id) ?? unit.id),
    sameList,
  );
  const n = commit.index + 1;
  // Said in the bar, so a file with nothing to read takes one row.
  const facts = file.parts.flatMap(({ unit }) =>
    unit.kind === "hunk" ? [] : [describeUnit(unit)],
  );
  const hunks = file.parts.flatMap(({ ref, unit }, at) =>
    unit.kind === "hunk" ? [{ ref, unit, key: unitKeys[at] ?? unit.id }] : [],
  );
  return (
    // Files that are only their bar stack as rows, with no gap between them.
    <div
      data-bare={hunks.length === 0 ? "" : undefined}
      className="space-y-1 [&[data-bare]:has(+[data-bare])]:mb-0"
    >
      <FileBar>
        <Check
          checked={fileViewed}
          onChange={(on) => setFileViewed(commit, file.path, on)}
          name={`Read ${asText(file.path)} in commit ${n}`}
        />
        <FilePath path={file.path} />
        {draft === undefined ? null : <DraftChip at={draft.at} />}
        {only ? null : <Stats added={own.added} removed={own.removed} />}
        {facts.map((fact) => (
          <span key={fact} className="meta shrink-0 text-muted-foreground">
            {fact}
          </span>
        ))}
        <FileCheck commit={commit.index} path={file.path} />
        <FileCoverage tally={tally} />
        <FileStale path={file.path} />
        <CopyPath path={file.path} />
      </FileBar>
      {fileViewed && !revealed
        ? null
        : hunks.map(({ ref, unit, key }, i) => (
            // Keyed by the rows it holds, which a save or a new version mostly leaves alone, so
            // both patch its rows in place.
            <HunkBlock key={key} unitRef={ref} hunk={unit} commit={commit} later={i > 0} />
          ))}
    </div>
  );
});

/** What the hunk's own part of a commit says, apart from the commit around it. */
const aboutUnit = (commit: ProjectedCommit, unit: UnitId) => [
  commit.index,
  commit.message,
  (commit.concerns ?? []).filter((k) => k.unit === unit),
];

/**
 * One hunk and what is said about it as a whole: the agent's narration, a diagram, answers from
 * the last version. The narration and answers are notes beside the hunk's caption.
 */
function sameHunkBlock(
  a: { unitRef: UnitRef; hunk: Unit; commit: ProjectedCommit; later: boolean },
  b: { unitRef: UnitRef; hunk: Unit; commit: ProjectedCommit; later: boolean },
): boolean {
  return (
    a.hunk === b.hunk &&
    a.later === b.later &&
    (a.unitRef === b.unitRef || sameValue(a.unitRef, b.unitRef)) &&
    (a.commit === b.commit ||
      sameValue(aboutUnit(a.commit, a.hunk.id), aboutUnit(b.commit, b.hunk.id)))
  );
}

const HunkBlock = memo(function HunkBlock({
  unitRef,
  hunk,
  commit,
  later,
}: {
  unitRef: ProjectedCommit["refs"][number];
  hunk: Extract<Unit, { kind: "hunk" }>;
  commit: ProjectedCommit;
  /** Not the first hunk of its file, so it stands off from the one above. */
  later: boolean;
}) {
  const narration = unitRef.narration?.trim() ?? "";
  const answers = useReviewSelect(
    (view) =>
      cardsAt(
        answersOf(view.state),
        commit.index,
        hunk.id,
        commit.refs.map((r) => r.unit),
      ),
    sameList,
  );
  return (
    <div data-margin-block className={cn("flex flex-col gap-2", later && "pt-4")}>
      {narration === "" && answers.length === 0 ? null : (
        <MarginNote anchor="block" className="space-y-2">
          {narration === "" ? null : <AgentNote small>{narration}</AgentNote>}
          {answers.map((card) => (
            <AnswerCard key={card.id} card={card} className="ml-0" />
          ))}
        </MarginNote>
      )}
      {unitRef.diagram?.trim() ? (
        <MarginSpan>
          <Diagram source={unitRef.diagram} title={`Diagram of ${asText(hunk.path)}`} />
        </MarginSpan>
      ) : null}
      <Drawings commit={commit} unit={hunk.id} />
      <Hunk hunk={hunk} commit={commit} />
    </div>
  );
}, sameHunkBlock);

/** The end of a chapter not yet read: one way on, at the text's own edge. */
/** Once the review has ended it keeps its room but says nothing, so no chapter moves. */
function EndOfCommit({ last, off, onRead }: { last: boolean; off: boolean; onRead: () => void }) {
  return (
    <div data-chapter-end className={cn("pt-6 pb-4", off && "invisible")}>
      <Button
        variant="link"
        size="sm"
        className="group/next h-8 gap-1.5 px-0 font-medium text-foreground text-ui hover:no-underline"
        onClick={onRead}
        aria-keyshortcuts="v"
      >
        <span className="underline decoration-[1.5px] decoration-ochre underline-offset-[5px] group-hover/next:decoration-foreground">
          {last ? "Mark read" : "Mark read & continue"}
        </span>
        {last ? null : <ArrowDownIcon aria-hidden />}
        <Kbd className="ml-1 text-muted-foreground">v</Kbd>
      </Button>
    </div>
  );
}
