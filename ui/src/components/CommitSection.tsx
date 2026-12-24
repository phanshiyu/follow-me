import {
  ArrowDownIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  EllipsisIcon,
} from "lucide-react";
import { Children, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { cardsAt } from "../lib/answers.ts";
import { api } from "../lib/api.ts";
import { bodyOf, type FileGroup, filesOf, noteOf, sectionLabel, titleOf } from "../lib/commit.ts";
import { type BoxKind, composeComment, type Draft } from "../lib/compose.ts";
import { fileKey } from "../lib/coverage.ts";
import { drawCommit, fullWidth } from "../lib/drawings.ts";
import { commitStats, ownersOf } from "../lib/rows.ts";
import { badgesOf } from "../lib/stack.ts";
import { chipOf, conventional } from "../lib/title.ts";
import type { ProjectedCommit, Unit, UnitId } from "../lib/wire.ts";
import { chromePx, scrollToCommit, useCoverage, usePage } from "../page.tsx";
import { useAnswers, useDerived, usePlacements, useReview } from "../store.tsx";
import { AnswerCard, ConcernCard } from "./Cards.tsx";
import { CarriedCard } from "./Carried.tsx";
import { Check } from "./Check.tsx";
import { FileCheck } from "./Checks.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { CommitCoverage, FileCoverage, FileStale } from "./Coverage.tsx";
import { Diagram } from "./Diagram.tsx";
import { Drawings, useAskDrawing } from "./Drawings.tsx";
import { boxActions, Hunk } from "./Hunk.tsx";
import { Manuscript, MarginMode, MarginNote, useInMargin } from "./Margin.tsx";
import { Markdown } from "./Markdown.tsx";
import { Dot, Signature, ThreadCard } from "./Thread.tsx";

function describeUnit(unit: Exclude<Unit, { kind: "hunk" }>): string {
  if (unit.kind === "mode") return `mode change ${unit.from} → ${unit.to}`;
  const change = unit.before === null ? "added" : unit.after === null ? "deleted" : "changed";
  return `${unit.reason} file ${change}`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * A commit title with its conventional prefix as a quiet chip: "feat · limit" then the words. The
 * prefix stays in the text a screen reader hears, and in the tooltip.
 */
export function TitleText({
  title,
  className,
  roomy = true,
}: {
  title: string;
  className?: string;
  /** False where width is tight: the chip gives way to the words on a phone. */
  roomy?: boolean;
}) {
  const parts = conventional(title);
  if (parts === null) return <span className={className}>{title}</span>;
  return (
    <span className={cn("min-w-0", className)}>
      <span
        aria-hidden
        className={cn(
          "meta mr-2 inline-block align-[1px] font-sans text-muted-foreground",
          !roomy && "max-sm:hidden",
        )}
      >
        {chipOf(parts)}
      </span>
      <span className="sr-only">{title.slice(0, title.length - parts.rest.length)}</span>
      {parts.rest}
    </span>
  );
}

/** The agent's note in its own voice: a violet aside with the agent's mark. */
function AgentNote({ children, small = false }: { children: string; small?: boolean }) {
  return (
    <aside aria-label="Agent's note" className={cn("max-w-[66ch]", small && "max-w-[72ch]")}>
      <p className="meta mb-1 flex items-center gap-1.5 text-muted-foreground">
        <Signature author="agent" />
        <Dot />
        <span>{small ? "on this hunk" : "on this commit"}</span>
      </p>
      <p className="voice-agent whitespace-pre-wrap border-[var(--ref-violet)] border-l-2 pl-3">
        {children}
      </p>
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
  return (
    <span className="shrink-0 font-medium font-sans text-ui not-italic tabular-nums">
      {added > 0 ? <span className="text-add">+{added}</span> : null}
      {added > 0 && removed > 0 ? " " : null}
      {removed > 0 ? <span className="text-del">−{removed}</span> : null}
    </span>
  );
}

/** A path in mono: the directory muted, the file's own name in ink. */
function FilePath({ path }: { path: string }) {
  const cut = path.lastIndexOf("/") + 1;
  return (
    <span className="min-w-0 truncate font-mono text-[13px]" title={path}>
      <span className="text-muted-foreground">{path.slice(0, cut)}</span>
      <span className="font-medium text-foreground">{path.slice(cut)}</span>
    </span>
  );
}

/** The running head's height; the file headings stick under it. */
const RUNNING_PX = 36;

/**
 * The chapter's running head: sticky under the page header, it keeps Viewed and ⋯ beside the
 * chapter's opening, and once the title has scrolled under it reads "4 · Add a token bucket"
 * over a hairline.
 */
function RunningHead({
  n,
  title,
  heading,
  children,
}: {
  n: number;
  title: string;
  heading: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  const [stuck, setStuck] = useState(false);
  // Read on scroll, a frame at a time: an observer misses a jump that carries the title from
  // below the screen to above it in one go.
  useEffect(() => {
    let frame = 0;
    const check = () => {
      frame = 0;
      const element = heading.current;
      if (element !== null)
        setStuck(element.getBoundingClientRect().bottom < chromePx() + RUNNING_PX);
    };
    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(check);
    };
    check();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [heading]);
  return (
    <div
      data-running-head
      data-stuck={stuck ? "" : undefined}
      className={cn(
        "pointer-events-none sticky top-[var(--chrome-h,3.25rem)] z-20 flex h-9 items-center gap-2 border-b border-transparent [&>*]:pointer-events-auto",
        "-mr-[var(--page-pr)] -ml-[var(--page-pl)] pr-[var(--page-pr)] pl-[var(--page-pl)] transition-[background-color,border-color] duration-150",
        stuck && "border-border bg-background/90 backdrop-blur-md",
      )}
    >
      <p
        aria-hidden
        className={cn(
          "min-w-0 truncate font-serif text-entry text-foreground transition-opacity duration-150",
          stuck ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <span className="text-ochre-ink italic oldstyle-nums">{n}</span>
        <span className="text-muted-foreground"> · </span>
        {title}
      </p>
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
      aria-label={copied ? `Copied ${path}` : `Copy path ${path}`}
      title={copied ? "Copied" : "Copy path"}
      className="text-muted-foreground"
      onClick={() => {
        void navigator.clipboard.writeText(path).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

export function CommitSection({ commit }: { commit: ProjectedCommit }) {
  const { state, run } = useReview();
  const { units, owners } = useDerived();
  const answers = useAnswers();
  const askDrawing = useAskDrawing();
  const placements = usePlacements();
  const shownUnits = commit.refs.map((r) => r.unit);
  const [box, setBox] = useState<{ anchor: "message" | "position"; kind: BoxKind } | null>(null);
  /** The reader opened this Viewed commit, so its code eases in rather than appearing at once. */
  const [eased, setEased] = useState(false);
  const said = state.comments.filter(
    (c) =>
      (c.anchor.kind === "message" || c.anchor.kind === "position") &&
      c.anchor.commit === commit.index &&
      !fullWidth(c, false),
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
  const {
    isViewed,
    setViewed,
    isFileViewed,
    setFileViewed,
    isRevealed,
    reveal,
    conceal,
    resolved,
  } = usePage();
  const viewed = isViewed(commit);
  const collapsed = viewed && !isRevealed(commit.index);
  const n = commit.index + 1;
  const label = `commit-${n}`;
  const title = titleOf(commit.message);
  const body = bodyOf(commit.message);
  const note = noteOf(commit);
  const files = filesOf(commit, units);
  const coverage = useCoverage();
  const stats = commitStats(commit, units, owners);
  const open = badgesOf(commit, state.comments, state.concerns, resolved).open;
  const last = commit.index === state.commits.length - 1;
  const summary = [
    plural(files.length, "file"),
    ...(open > 0 ? [plural(open, "open thread")] : []),
  ];
  const commitCards = [
    ...cardsAt(answers, commit.index, null, shownUnits).map((card) => (
      <AnswerCard key={card.id} card={card} className="ml-0" />
    )),
    ...(commit.concerns ?? [])
      .filter((k) => k.unit === undefined || units.get(k.unit)?.kind !== "hunk")
      .map((concern) => <ConcernCard key={concern.id} concern={concern} className="ml-0" />),
    ...placements
      .filter((p) => p.commit === commit.index && p.unit === null && !fullWidth(p.comment, false))
      .map((placed) => <CarriedCard key={placed.comment.id} placement={placed} className="ml-0" />),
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
    state.comments.some((c) => c.anchor.kind === "hunk" && c.anchor.commit === commit.index) ||
    placements.some((p) => p.commit === commit.index);
  const heading = useRef<HTMLHeadingElement>(null);
  const parts = conventional(title);
  const titleRest = parts === null ? title : parts.rest;
  const titlePrefix = parts === null ? "" : title.slice(0, title.length - parts.rest.length);
  const kicker =
    parts !== null
      ? chipOf(parts)
      : commit.section === undefined
        ? `Commit ${n} of ${state.commits.length}`
        : sectionLabel(commit.section);
  const showAll = () => {
    setEased(true);
    for (const file of files) reveal(commit.index, file.path);
  };
  const hideAll = () => {
    setEased(false);
    for (const file of files) conceal(commit.index, file.path);
  };
  return (
    <section
      id={label}
      data-commit={commit.index}
      aria-labelledby={`commit-${n}-heading`}
      // The last section, with the finish card under it, fills the viewport so every commit can scroll to the top.
      className={cn(
        "relative scroll-mt-[var(--chrome-h,3.25rem)] last-of-type:min-h-[calc(100vh-var(--chrome-h,3.25rem)-var(--finish-h,0px))]",
        collapsed ? "pb-6" : "pb-4",
      )}
    >
      <RunningHead n={n} title={title} heading={heading}>
        <Check
          className="ml-auto"
          checked={viewed}
          onChange={(on) => setViewed(commit, on)}
          name={`Viewed commit ${n}`}
        >
          Viewed
        </Check>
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
              Comment on the commit message
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void askDrawing(drawCommit(commit))}>
              Draw this commit
            </DropdownMenuItem>
            {state.mode === "split" ? (
              <DropdownMenuItem onSelect={() => setBox({ anchor: "position", kind: "flag" })}>
                Move this commit…
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </RunningHead>
      {/* The running head's own row overlays this one, so Viewed sits level with the label. */}
      <header className="relative -mt-9 flex items-start gap-3 pt-2 pr-36 max-sm:pr-28">
        <span
          aria-hidden
          data-folio
          className="shrink-0 rounded-sm font-serif text-[34px] text-ochre italic leading-[40px] oldstyle-nums folio:absolute folio:top-[22px] folio:right-[calc(100%+22px)] folio:text-folio"
        >
          {n}
        </span>
        <div className="min-w-0 flex-1">
          <p className="meta flex h-5 items-center gap-2 text-muted-foreground">{kicker}</p>
          {/* Focus lands here when the page moves to this commit, so Tab carries on from it. */}
          <h2
            ref={heading}
            id={`commit-${n}-heading`}
            tabIndex={-1}
            className="mt-1 rounded-sm font-medium font-serif text-chapter text-foreground tracking-[-0.01em] outline-none [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
          >
            <span className="sr-only">{titlePrefix}</span>
            {titleRest}
          </h2>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-ui">
            <span className="tabular-nums">
              {summary[0]} · <Stats added={stats.added} removed={stats.removed} />
            </span>
            <CommitCoverage commit={commit.index} />
          </p>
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
            {summary[0]} · <Stats added={stats.added} removed={stats.removed} />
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
            <Manuscript className="min-h-0 min-w-0 space-y-4 overflow-clip pt-4">
              <div data-margin-block className="flex flex-col gap-4">
                {body === "" ? null : (
                  <div
                    data-margin-anchor
                    className="prose-fm prose-serif max-w-[66ch] font-serif text-body text-foreground"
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
                        draftKey={`${box.anchor}|${commit.index}`}
                        actions={boxActions(post(box.anchor))}
                      />
                    )}
                  </MarginNote>
                )}
                {commit.diagram?.trim() ? (
                  <Diagram source={commit.diagram} title={`Diagram of commit ${n}`} />
                ) : null}
                <Drawings commit={commit} unit={null} />
              </div>
              {files.map((file) => {
                const fileViewed = isFileViewed(commit, file.path);
                const own = fileStats(file, commit.index, owners);
                return (
                  <div key={file.path} className="space-y-1">
                    {/* Sticks under the running head, so a long file never loses its name. */}
                    <div
                      data-file-head
                      className="sticky top-[calc(var(--chrome-h,3.25rem)+var(--running-h))] z-10 flex h-9 items-center gap-2 bg-background/90 text-ui backdrop-blur-sm"
                    >
                      <FilePath path={file.path} />
                      <CopyPath path={file.path} />
                      <Stats added={own.added} removed={own.removed} />
                      <FileCheck commit={commit.index} path={file.path} />
                      <FileCoverage tally={coverage?.files.get(fileKey(commit.index, file.path))} />
                      <FileStale path={file.path} />
                      <Check
                        className="ml-auto"
                        checked={fileViewed}
                        onChange={(on) => setFileViewed(commit, file.path, on)}
                        name={`Viewed ${file.path} in commit ${n}`}
                      >
                        Viewed
                      </Check>
                    </div>
                    {fileViewed && !isRevealed(commit.index, file.path)
                      ? null
                      : file.parts.map(({ ref, unit }) =>
                          unit.kind === "hunk" ? (
                            <HunkBlock key={ref.unit} unitRef={ref} hunk={unit} commit={commit}>
                              {cardsAt(answers, commit.index, unit.id, shownUnits).map((card) => (
                                <AnswerCard key={card.id} card={card} className="ml-0" />
                              ))}
                            </HunkBlock>
                          ) : (
                            <div
                              key={ref.unit}
                              className="meta border-border border-t py-2.5 text-muted-foreground"
                            >
                              {describeUnit(unit)}
                            </div>
                          ),
                        )}
                  </div>
                );
              })}
              {viewed ? null : (
                <EndOfCommit
                  n={n}
                  open={open}
                  last={last}
                  onViewed={() => setViewed(commit, true)}
                  onSkip={() => scrollToCommit(commit.index + 1)}
                />
              )}
            </Manuscript>
          </MarginMode>
        </div>
      )}
    </section>
  );
}

/**
 * One hunk and what is said about it as a whole: the agent's narration, a diagram, answers from
 * the last version. The narration and answers are notes beside the hunk's caption.
 */
function HunkBlock({
  unitRef,
  hunk,
  commit,
  children,
}: {
  unitRef: ProjectedCommit["refs"][number];
  hunk: Extract<Unit, { kind: "hunk" }>;
  commit: ProjectedCommit;
  children: ReactNode;
}) {
  const narration = unitRef.narration?.trim() ?? "";
  const cards = Children.toArray(children);
  return (
    <div data-margin-block className="flex flex-col gap-2">
      {narration === "" && cards.length === 0 ? null : (
        <MarginNote anchor="block" className="space-y-2">
          {narration === "" ? null : <AgentNote small>{narration}</AgentNote>}
          {cards}
        </MarginNote>
      )}
      {unitRef.diagram?.trim() ? (
        <Diagram source={unitRef.diagram} title={`Diagram of ${hunk.path}`} />
      ) : null}
      <Drawings commit={commit} unit={hunk.id} />
      <Hunk hunk={hunk} commit={commit} />
    </div>
  );
}

/** The end of an unviewed commit: mark it Viewed and move on, or skip ahead without marking. */
function EndOfCommit({
  n,
  open,
  last,
  onViewed,
  onSkip,
}: {
  n: number;
  open: number;
  last: boolean;
  onViewed: () => void;
  onSkip: () => void;
}) {
  return (
    <div data-chapter-end className="flex flex-col items-center gap-3 pt-10 pb-6 text-center">
      {/* An asterism, set from the serif's own asterisks: two over one. */}
      <span
        aria-hidden
        className="grid grid-cols-2 place-items-center gap-x-1 font-serif text-[34px] text-ochre leading-[16px]"
      >
        <span>*</span>
        <span>*</span>
        <span className="col-span-2">*</span>
      </span>
      <p className="smallcaps font-serif text-entry text-muted-foreground">
        End of commit {n}
        {open > 0 ? ` · ${plural(open, "open thread")}` : ""}
      </p>
      <span className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
        <Button
          variant="link"
          size="sm"
          className="group/next h-8 gap-1.5 px-0 font-medium text-foreground text-ui hover:no-underline"
          onClick={onViewed}
          aria-keyshortcuts="v"
        >
          <span className="underline decoration-[1.5px] decoration-ochre underline-offset-[5px] group-hover/next:decoration-foreground">
            {last ? "Mark read" : "Mark read & continue"}
          </span>
          {last ? null : <ArrowDownIcon aria-hidden />}
          <kbd className="ml-1 rounded-sm border border-border px-1 font-mono text-caption text-muted-foreground">
            v
          </kbd>
        </Button>
        {last ? null : (
          <Button
            variant="link"
            size="sm"
            className="h-8 px-0 text-muted-foreground text-ui hover:text-foreground"
            onClick={onSkip}
          >
            Skip to commit {n + 1}
          </Button>
        )}
      </span>
    </div>
  );
}
