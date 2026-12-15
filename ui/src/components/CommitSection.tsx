import {
  ArrowDownIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  EllipsisIcon,
} from "lucide-react";
import { Children, type ReactNode, useState } from "react";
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
import { bodyOf, type FileGroup, filesOf, noteOf, titleOf } from "../lib/commit.ts";
import { type BoxKind, composeComment, type Draft } from "../lib/compose.ts";
import { fileKey } from "../lib/coverage.ts";
import { isOfferThread } from "../lib/offers.ts";
import { commitStats, ownersOf } from "../lib/rows.ts";
import { badgesOf } from "../lib/stack.ts";
import { chipOf, conventional } from "../lib/title.ts";
import type { ProjectedCommit, Unit, UnitId } from "../lib/wire.ts";
import { scrollToCommit, useCoverage, usePage } from "../page.tsx";
import { useAnswers, useDerived, usePlacements, useReview } from "../store.tsx";
import { AnswerCard, ConcernCard } from "./Cards.tsx";
import { CarriedCard } from "./Carried.tsx";
import { Check } from "./Check.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { CommitCoverage, FileCoverage, FileStale } from "./Coverage.tsx";
import { Diagram } from "./Diagram.tsx";
import { boxActions, Hunk } from "./Hunk.tsx";
import { Manuscript, MarginNote } from "./Margin.tsx";
import { Markdown } from "./Markdown.tsx";
import { Offers } from "./Offers.tsx";
import { ThreadCard } from "./Thread.tsx";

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
          "mr-2 inline-block rounded bg-muted px-1.5 py-px align-[1px] font-medium font-mono text-[11px] text-muted-foreground leading-4",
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
    <aside
      aria-label="Agent's note"
      className="flex max-w-[72ch] gap-2.5 border-[var(--ref-violet)] border-l-2 py-0.5 pl-3"
    >
      <span
        aria-hidden
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--ref-violet)] text-white",
          small ? "mt-0" : "mt-0.5",
        )}
      >
        <BotIcon className="size-3" />
      </span>
      <p
        className={cn("whitespace-pre-wrap", small ? "text-[13px] leading-5" : "text-sm leading-6")}
      >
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
    <span className="shrink-0 font-mono text-xs tabular-nums">
      {added > 0 ? <span className="text-emerald-700 dark:text-emerald-400">+{added}</span> : null}
      {added > 0 && removed > 0 ? " " : null}
      {removed > 0 ? <span className="text-rose-700 dark:text-rose-400">−{removed}</span> : null}
    </span>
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
  const placements = usePlacements();
  const shownUnits = commit.refs.map((r) => r.unit);
  const [box, setBox] = useState<{ anchor: "message" | "position"; kind: BoxKind } | null>(null);
  /** The reader opened this Viewed commit, so its code eases in rather than appearing at once. */
  const [eased, setEased] = useState(false);
  const said = state.comments.filter(
    (c) =>
      (c.anchor.kind === "message" || c.anchor.kind === "position") &&
      c.anchor.commit === commit.index &&
      !isOfferThread(commit, c),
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
      .filter((p) => p.commit === commit.index && p.unit === null)
      .map((placed) => <CarriedCard key={placed.comment.id} placement={placed} className="ml-0" />),
  ];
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
        "scroll-mt-[var(--chrome-h,2.75rem)] last-of-type:min-h-[calc(100vh-var(--chrome-h,2.75rem)-var(--finish-h,0px))]",
        collapsed ? "pb-2" : "pb-10",
      )}
    >
      <header className="sticky top-[var(--chrome-h,2.75rem)] z-20 -mx-6 flex h-11 items-center gap-3 border-b bg-background/95 px-6 backdrop-blur max-sm:-mx-3 max-sm:gap-2 max-sm:px-3">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-xs tabular-nums">
          {n}
        </span>
        {/* Focus lands here when the page moves to this commit, so Tab carries on from it. */}
        <h2
          id={`commit-${n}-heading`}
          tabIndex={-1}
          title={title}
          className="min-w-0 truncate rounded-sm font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
        >
          <TitleText title={title} roomy={false} />
        </h2>
        {/* On a phone the title needs the width; each file bar still shows its coverage. */}
        <span className="contents max-sm:hidden">
          <CommitCoverage commit={commit.index} />
        </span>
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
            <Button variant="ghost" size="icon-sm" aria-label={`More on commit ${n}`}>
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem onSelect={() => setBox({ anchor: "message", kind: "ask" })}>
              Comment on the commit message
            </DropdownMenuItem>
            {state.mode === "split" ? (
              <DropdownMenuItem onSelect={() => setBox({ anchor: "position", kind: "flag" })}>
                Move this commit…
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      {viewed ? (
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={collapsed ? undefined : `${label}-body`}
          onClick={collapsed ? showAll : hideAll}
          className="mt-2 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-muted-foreground text-sm outline-none hover:bg-muted/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
        >
          {collapsed ? (
            <ChevronRightIcon aria-hidden className="size-4" />
          ) : (
            <ChevronDownIcon aria-hidden className="size-4" />
          )}
          <span>
            <span className="sr-only">
              {collapsed ? "Show" : "Hide"} commit {n}:{" "}
            </span>
            {summary[0]} · <Stats added={stats.added} removed={stats.removed} />
            {summary.slice(1).map((part) => ` · ${part}`)}
          </span>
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
          <Manuscript className="min-h-0 min-w-0 space-y-4 overflow-clip pt-4">
            <div data-margin-block className="flex flex-col gap-4">
              {body === "" ? null : (
                <div data-margin-anchor className="max-w-[72ch] text-sm leading-6">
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
              <Offers commit={commit} unit={null} />
            </div>
            {files.map((file) => {
              const fileViewed = isFileViewed(commit, file.path);
              const own = fileStats(file, commit.index, owners);
              return (
                <div key={file.path} className="space-y-2">
                  {/* Sticks under the commit header, so a long file never loses its name. */}
                  <div className="sticky top-[calc(var(--chrome-h,2.75rem)+2.75rem)] z-10 -mx-1 flex h-9 items-center gap-2 bg-background/95 px-1 text-sm backdrop-blur">
                    <span className="min-w-0 truncate font-medium font-mono" title={file.path}>
                      {file.path}
                    </span>
                    <CopyPath path={file.path} />
                    <Stats added={own.added} removed={own.removed} />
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
                            className="rounded-lg border bg-card px-3 py-2 text-muted-foreground text-sm"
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
      <Offers commit={commit} unit={hunk.id} />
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
    <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed px-4 py-2 text-sm">
      <span className="text-muted-foreground">
        End of commit {n}
        {open > 0 ? ` · ${plural(open, "open thread")}` : ""}
      </span>
      <span className="ml-auto flex items-center gap-1.5">
        {last ? null : (
          <Button variant="ghost" size="sm" onClick={onSkip}>
            Skip to commit {n + 1}
          </Button>
        )}
        <Button size="sm" onClick={onViewed} aria-keyshortcuts="v">
          {last ? "Mark viewed" : "Viewed, next commit"}
          {last ? null : <ArrowDownIcon />}
          <kbd className="ml-1 rounded border border-primary-foreground/30 px-1 font-mono text-[10px] leading-4 opacity-80">
            v
          </kbd>
        </Button>
      </span>
    </div>
  );
}
