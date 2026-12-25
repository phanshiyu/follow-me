import { ArrowDownIcon, ChevronsUpDownIcon, MessageSquarePlusIcon } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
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
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { followable } from "../lib/anchorRows.ts";
import { api } from "../lib/api.ts";
import { commentsByHunk, hunkAt, placementsByHunk, refRowsByHunk } from "../lib/byHunk.ts";
import { asText } from "../lib/bytes.ts";
import { hunkHeader } from "../lib/commit.ts";
import { type BoxKind, composeComment, type Draft } from "../lib/compose.ts";
import { describeMark, missingTestDraft } from "../lib/coverage.ts";
import { drawingLabel, fullWidth } from "../lib/drawings.ts";
import { sameList } from "../lib/external.ts";
import { intraline, markChanged, pairChanges, type Range, type Span } from "../lib/highlight.ts";
import { useNear } from "../lib/near.ts";
import {
  arrival,
  describeRows,
  FIRST_ROWS,
  foldContext,
  type Gap,
  hunkTitle,
  type LineNumber,
  LONG_HUNK,
  opening,
  ownersOf,
  type Row,
  rowKeys,
  rowsOf,
  scopeOf,
  wholeFile,
} from "../lib/rows.ts";
import {
  anchorFor,
  bodyIndexes,
  concernRow,
  lastShown,
  pickRow,
  rowsBetween,
  rowsOfAnchor,
  selectionRange,
  snapshotRows,
  stepRow,
} from "../lib/selection.ts";
import { bareTitle } from "../lib/title.ts";
import { around, onUnfold } from "../lib/unfold.ts";
import { useSpans } from "../lib/useSpans.ts";
import type { HunkLine, ProjectedCommit, TextHunk } from "../lib/wire.ts";
import { scrollToCommit, useCoverage, usePageActions, usePageSelect } from "../page.tsx";
import { coverageDataOf, derivedOf, placementsOf, useActions, useReviewSelect } from "../store.tsx";
import { ConcernCard } from "./Cards.tsx";
import { CarriedCard } from "./Carried.tsx";
import { type BoxAction, CommentBox } from "./CommentBox.tsx";
import { MarkDetails } from "./Coverage.tsx";
import { useDrawPick } from "./Drawings.tsx";
import { MarginNote, MarginSpan, useInMargin } from "./Margin.tsx";
import { ThreadCard } from "./Thread.tsx";

/** A row's code: its syntax spans, and what changed against its paired row marked on top. */
function Code({
  line,
  spans,
  changed,
}: {
  line: HunkLine;
  spans: Span[] | undefined;
  changed: readonly Range[] | undefined;
}) {
  const text = textOf(line);
  if (spans === undefined && changed === undefined) return <>{text || " "}</>;
  const base = spans ?? [{ text, tone: null }];
  const shown = changed === undefined ? base : markChanged(base, changed);
  const mark = line.op === "+" ? "dw-add" : "dw-del";
  const classOf = (span: Span) =>
    cn(span.tone !== null && `tok-${span.tone}`, span.changed && mark) || undefined;
  return (
    <>
      {shown.map((span, i) => (
        // Spans have no identity beyond their position in the row.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <span key={i} className={classOf(span)}>
          {span.text}
        </span>
      ))}
    </>
  );
}

const textOf = (line: HunkLine) => asText(line.text.replace(/\n$/, ""));

/** Word marks for every removed row and the added row that replaces it, by body index. */
function intralineMarks(body: readonly HunkLine[], rows: readonly Row[]): Map<number, Range[]> {
  const order = rows.map((row) => ({
    index: row.kind === "line" ? row.line : -1,
    op: row.kind === "line" && row.mine ? (body[row.line]?.op ?? null) : null,
  }));
  const marks = new Map<number, Range[]>();
  for (const [removed, added] of pairChanges(order)) {
    const before = body[removed];
    const after = body[added];
    if (before === undefined || after === undefined) continue;
    const found = intraline(textOf(before), textOf(after));
    if (found === null) continue;
    marks.set(removed, found.before);
    marks.set(added, found.after);
  }
  return marks;
}

/**
 * Lines that later commits bring, as one row. With one commit the row is the way to it, out of the
 * Tab order since j and k reach it too. With several it opens the list of them, and takes a Tab
 * stop, since no key reaches them one by one.
 */
function Fold({ row }: { row: Extract<Row, { kind: "fold" }> }) {
  const { says, which } = arrival(row);
  // A pick is followed once the menu has closed: a jump made before that loses its focus.
  const picked = useRef<number | null>(null);
  const label = (
    <span className="relative flex items-center gap-1.5 bg-code-paper px-2.5">
      <ArrowDownIcon aria-hidden className="size-3" />
      <span>
        {says} <span className="text-ochre-ink tabular-nums">{which}</span>
      </span>
    </span>
  );
  // On a phone it stays in view beside long code, as the cards do.
  const rule =
    "fold-rule meta flex h-7 w-full items-center justify-center font-sans text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] max-sm:sticky max-sm:left-0 max-sm:w-[100cqw]";
  if (row.commits.length === 1) {
    return (
      <button
        type="button"
        tabIndex={-1}
        title={`Go to commit ${row.commit + 1}`}
        className={rule}
        onClick={() => scrollToCommit(row.commit)}
      >
        {label}
      </button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={rule}>{label}</DropdownMenuTrigger>
      <DropdownMenuContent
        className="w-72"
        onCloseAutoFocus={(event) => {
          if (picked.current === null) return;
          event.preventDefault();
          scrollToCommit(picked.current);
          picked.current = null;
        }}
      >
        <FoldCommits
          commits={row.commits}
          onPick={(commit) => {
            picked.current = commit;
          }}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The commits a fold names, each a way to it. Read only while the menu is open. */
function FoldCommits({
  commits,
  onPick,
}: {
  commits: readonly number[];
  onPick: (commit: number) => void;
}) {
  const all = useReviewSelect((view) => view.state.commits);
  return commits.map((commit) => (
    <DropdownMenuItem
      key={commit}
      className="items-baseline gap-2.5"
      onSelect={() => onPick(commit)}
    >
      <span className="w-5 shrink-0 text-right text-ochre-ink tabular-nums">{commit + 1}</span>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {bareTitle(all[commit]?.message ?? "")}
      </span>
    </DropdownMenuItem>
  ));
}

/** A drawn thread takes the text column's width, edge to edge with the code. */
const WIDE = "mx-0 max-w-none";

/** How many more rows of a long hunk a press shows. */
const MORE_ROWS = 240;

/** Leading space in characters, tabs as four, for a wrapped row's hanging indent. */
function indentOf(text: string): number {
  const lead = /^[ \t]*/.exec(text)?.[0] ?? "";
  return [...lead].reduce((n, c) => n + (c === "\t" ? 4 : 1), 0);
}

function rowOf(node: Node | null, within: HTMLElement): number | null {
  const element = node instanceof Element ? node : node?.parentElement;
  const row = element?.closest<HTMLElement>("[data-row]");
  return row && within.contains(row) ? Number(row.dataset["row"]) : null;
}

const NONE: readonly never[] = [];
const NO_ROWS: ReadonlySet<number> = new Set();

const sameMarks = <T,>(
  a: ReadonlyMap<number, T> | undefined,
  b: ReadonlyMap<number, T> | undefined,
) =>
  a === b ||
  (a?.size === b?.size &&
    [...(a ?? [])].every(([row, mark]) => JSON.stringify(mark) === JSON.stringify(b?.get(row))));

const sameNumbers = (a: readonly LineNumber[], b: readonly LineNumber[]) =>
  a.length === b.length && a.every((n, i) => n.old === b[i]?.old && n.new === b[i]?.new);

/** The threads, carried threads and ref targets on this hunk as this commit shows it. */
function useOnHunk(hunk: TextHunk, commit: number) {
  const key = hunkAt(commit, hunk.id);
  const comments = useReviewSelect((view) => commentsByHunk(view.state).get(key) ?? NONE, sameList);
  const placements = useReviewSelect(
    (view) => placementsByHunk(placementsOf(view.state)).get(key) ?? NONE,
    sameList,
  );
  const refRows = useReviewSelect(
    (view) =>
      refRowsByHunk({
        state: view.state,
        lookups: derivedOf(view.state),
        names: view.shown.rows,
      }).get(key) ?? NONE,
    sameList,
  );
  return { comments, placements, refRows };
}

/**
 * The rows a commit never folds away in a hunk: under a thread, a concern, a carried thread or a
 * card, written by a ref in the agent's words, or picked.
 */
function keptRows(
  hunk: TextHunk,
  commit: ProjectedCommit,
  on: ReturnType<typeof useOnHunk>,
  under: ReadonlyMap<number, ReactNode> | undefined,
  pick: { readonly lines: readonly number[] } | null,
): ReadonlySet<number> {
  const kept = new Set<number>([...on.refRows, ...(pick?.lines ?? []), ...(under?.keys() ?? [])]);
  for (const { anchor } of on.comments) {
    if (anchor.kind !== "hunk") continue;
    for (const row of rowsOfAnchor(anchor, hunk.body)) kept.add(row);
  }
  for (const placed of on.placements) if (placed.row !== null) kept.add(placed.row);
  for (const concern of commit.concerns ?? []) {
    if (concern.unit !== hunk.id) continue;
    for (const row of bodyIndexes(hunk.body, concern.lines ?? [])) kept.add(row);
  }
  return kept;
}

/**
 * Ask and Flag for the rows just picked, in a bar under the last of them where the code starts, so
 * they never sit on the code. Pressing one keeps focus on the rows; the box takes it.
 */
function PickBar({ onBox }: { onBox: (kind: BoxKind) => void }) {
  const draw = useDrawPick();
  const onDraw = () => draw?.();
  const hold = (event: MouseEvent) => event.preventDefault();
  // In the margin it is a slip beside the pick; inline, a strip under it where the code starts.
  const margin = useInMargin();
  return (
    <div
      className={cn(
        "flex h-8 items-center gap-2 font-sans",
        margin
          ? "w-fit rounded-[4px] border border-border bg-card px-2 shadow-sheet"
          : "bg-[var(--pick-wash)] pl-[var(--code-x)] shadow-[inset_2px_0_0_var(--ochre)]",
      )}
    >
      <Button
        size="xs"
        title="Ask about these lines (a)"
        onMouseDown={hold}
        onClick={() => onBox("ask")}
      >
        Ask
      </Button>
      <Button
        size="xs"
        variant="outline"
        title="Flag these lines (f)"
        onMouseDown={hold}
        onClick={() => onBox("flag")}
      >
        Flag
      </Button>
      <Button
        size="xs"
        variant="outline"
        title="Ask the agent to draw these lines (d)"
        onMouseDown={hold}
        onClick={onDraw}
      >
        Draw
      </Button>
    </div>
  );
}

/** What the box offers. Both kinds reach the agent as soon as they are saved. */
export function boxActions(post: (draft: Draft) => Promise<boolean>) {
  return (kind: BoxKind): BoxAction[] => [
    {
      label: kind === "ask" ? "Send question" : "Send flag",
      primary: true,
      run: post,
    },
  ];
}

/**
 * One hunk as one commit shows it. The commit's own rows are the change, earlier commits' lines
 * read as context, later ones fold into a row that links down the page. Long lines wrap with a
 * hanging indent; on a phone they scroll sideways while the cards under a row stay in view.
 *
 * Any shown row can be picked: click or drag the gutter, shift-click to extend, or select text
 * in the code and take the "Comment on lines" it offers. A pick stays inside this hunk.
 */
export const Hunk = memo(function Hunk({
  hunk,
  commit,
  under,
}: {
  hunk: TextHunk;
  commit: ProjectedCommit;
  /** Cards that sit under a row, keyed by body index, besides the threads this hunk places. */
  under?: ReadonlyMap<number, ReactNode>;
}) {
  const { run } = useActions();
  // Each read of its own hunk, so a save elsewhere renders nothing here.
  const own = useReviewSelect((view) => ownersOf(hunk, derivedOf(view.state).owners), sameList);
  const at: readonly LineNumber[] = useReviewSelect(
    (view) => derivedOf(view.state).numbers.get(hunk.id) ?? NONE,
    sameNumbers,
  );
  // The file's, so that its hunks' code all starts in one place.
  const widest = useReviewSelect((view) => derivedOf(view.state).widest.get(hunk.path) ?? 0);
  const named = useReviewSelect((view) => view.shown.rows.get(hunk.id), Object.is);
  const drafted = useReviewSelect((view) => view.shown.drafted.get(hunk.id) ?? NO_ROWS);
  const fresh = useReviewSelect((view) => view.shown.fresh.get(hunk.id) ?? NO_ROWS);
  const rev = useReviewSelect((view) =>
    view.shown.fresh.has(hunk.id) ? (view.shown.draft?.rev ?? 0) : 0,
  );
  const on = useOnHunk(hunk, commit.index);
  const concernIds = new Set(
    (commit.concerns ?? []).flatMap((k) => (k.unit === hunk.id ? [k.id] : [])),
  );
  const decisions = useReviewSelect(
    (view) => view.state.concerns.filter((d) => concernIds.has(d.concern)),
    sameList,
  );
  const pick = usePageSelect((data) =>
    data.pick?.unit === hunk.id && data.pick.commit === commit.index ? data.pick : null,
  );
  const box = usePageSelect((data) => (pick === null ? null : (data.box?.kind ?? null)));
  const boxBody = usePageSelect((data) => (pick === null ? null : (data.box?.body ?? null)));
  const { setPick, setBox } = usePageActions();
  const card = useRef<HTMLDivElement>(null);
  const near = useNear(card);
  const spans = useSpans(hunk, near);
  const coverageOn = usePageSelect((data) => data.coverageOn);
  const measured = useReviewSelect((view) => view.coverage !== null);
  const coverage = coverageOn && measured;
  const marksHere = useReviewSelect((view) => coverageDataOf(view)?.marks.get(hunk.id), sameMarks);
  const covered = coverage ? marksHere : undefined;
  const rows = rowsOf(hunk.body, own, commit.index);
  const changed = useMemo(
    () => (near ? intralineMarks(hunk.body, rowsOf(hunk.body, own, commit.index)) : null),
    [near, hunk, own, commit.index],
  );
  const keys: readonly string[] = useMemo(
    () => (named?.length ? named : rowKeys(hunk.body, hunk.oldStart)),
    [named, hunk],
  );
  /** Context the reader opened, by row key: a new version may move those lines. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [limit, setLimit] = useState(FIRST_ROWS);
  const openRows = useCallback(
    (lines: readonly number[]) =>
      setOpened((before) => new Set([...before, ...lines.flatMap((i) => keys[i] ?? [])])),
    [keys],
  );
  // A jump to a definition or a ref opens the rows it lands on.
  useLayoutEffect(
    () =>
      onUnfold(commit.index, hunk.id, (row) => {
        openRows(around(row));
        setLimit(Number.POSITIVE_INFINITY);
      }),
    [commit.index, hunk.id, openRows],
  );
  const keep = keptRows(hunk, commit, on, under, pick);
  const allRows = foldContext(
    rows,
    keep,
    new Set(keys.flatMap((key, i) => (opened.has(key) ? [i] : []))),
  );
  // A long hunk renders its first rows and the rest on request, never hiding a row that matters.
  const lastKept = allRows.findLastIndex((r) => r.kind === "line" && keep.has(r.line));
  const cap = allRows.length > LONG_HUNK ? Math.max(limit, lastKept + 4) : allRows.length;
  const shownRows = allRows.slice(0, cap);
  const unshown = allRows.length - shownRows.length;
  const visible = shownRows.flatMap((r) => (r.kind === "line" ? [r.line] : []));
  const first = rows.find((r) => r.kind === "line" && r.mine);
  const scope = first?.kind === "line" ? scopeOf(hunk.body, first.line) : null;
  const whole = wholeFile(hunk.body, shownRows);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  /** The row last focused, by name: a save may move it. */
  const [focus, setFocus] = useState<string | null>(null);
  const container = useRef<HTMLDivElement>(null);
  /** Rows a text selection covers, offered for a comment at the end of the selection. */
  const [offer, setOffer] = useState<{
    readonly lines: readonly number[];
    readonly from: number;
    readonly top: number;
    readonly left: number;
  } | null>(null);
  // The offer goes with the selection, and with Escape.
  useEffect(() => {
    if (offer === null) return;
    const gone = () => {
      if (window.getSelection()?.isCollapsed ?? true) setOffer(null);
    };
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setOffer(null);
    };
    document.addEventListener("selectionchange", gone);
    window.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("selectionchange", gone);
      window.removeEventListener("keydown", onEscape);
    };
  }, [offer]);
  /** The row whose coverage mark was clicked, and the mark it hangs from. */
  const [details, setDetails] = useState<number | null>(null);
  const markAt = useRef<HTMLElement | null>(null);
  const openDetails = (row: number) => {
    const mark = container.current?.querySelector<HTMLElement>(
      `[data-row="${row}"] [data-coverage] button`,
    );
    if (mark === null || mark === undefined) return;
    markAt.current = mark;
    setDetails((open) => (open === row ? null : row));
  };

  const shownSet = new Set(visible);
  const threads = new Map<number, ReactNode[]>();
  /** The rows each row's notes are about, which light up with them. */
  const about = new Map<number, number[]>();
  const tell = (row: number, rows: readonly number[]) =>
    about.set(row, [...(about.get(row) ?? []), ...rows]);
  const loose: ReactNode[] = [];
  /** Threads with a diagram, full width under their row: never in the margin. */
  const drawn = new Map<number, ReactNode[]>();
  const drawnLoose: ReactNode[] = [];
  for (const comment of on.comments) {
    const { anchor } = comment;
    if (anchor.kind !== "hunk") continue;
    const named = rowsOfAnchor(anchor, hunk.body);
    // A drawing on no rows of its own sits above the hunk (Drawings).
    if (named.length === 0 && fullWidth(comment, false)) continue;
    const wide = fullWidth(comment, true);
    const card = (
      <ThreadCard
        key={comment.id}
        comment={comment}
        label={drawingLabel(comment, commit)}
        className={wide ? WIDE : undefined}
      />
    );
    const row = lastShown(named, shownSet);
    if (row === null) (wide ? drawnLoose : loose).push(card);
    else {
      const at = wide ? drawn : threads;
      at.set(row, [...(at.get(row) ?? []), card]);
      tell(row, named);
    }
  }
  for (const placed of on.placements) {
    if (placed.row === null && fullWidth(placed.comment, false)) continue;
    const wide = fullWidth(placed.comment, true);
    const card = (
      <CarriedCard key={placed.comment.id} placement={placed} className={wide ? WIDE : undefined} />
    );
    if (placed.row === null) loose.push(card);
    else {
      const at = wide ? drawn : threads;
      at.set(placed.row, [...(at.get(placed.row) ?? []), card]);
      tell(placed.row, [placed.row]);
    }
  }
  const ownRows = rows.flatMap((r) => (r.kind === "line" && r.mine ? [r.line] : []));
  for (const concern of commit.concerns ?? []) {
    if (concern.unit !== hunk.id) continue;
    const row = concernRow(concern.lines, hunk.body, ownRows);
    const card = <ConcernCard key={concern.id} concern={concern} commit={commit.index} />;
    if (row === null) loose.push(card);
    else {
      threads.set(row, [...(threads.get(row) ?? []), card]);
      tell(row, bodyIndexes(hunk.body, concern.lines ?? []));
    }
  }
  // A proofreader's bracket in the gutter: violet over the rows of a concern still on the table,
  // vermilion while that concern is a blocker nobody has decided, ochre over the rows your threads
  // are about.
  const blocked: Named = new Map();
  const concerned: Named = new Map();
  for (const concern of commit.concerns ?? []) {
    if (concern.unit !== hunk.id) continue;
    const decision = decisions.find((d) => d.concern === concern.id)?.decision;
    const rows = bodyIndexes(hunk.body, concern.lines ?? []);
    if (concern.severity === "blocker" && decision === undefined) name(blocked, rows, concern.id);
    if (decision !== "dismissed") name(concerned, rows, concern.id);
  }
  const discussed: Named = new Map();
  for (const { id, anchor } of on.comments) {
    if (anchor.kind === "hunk") name(discussed, rowsOfAnchor(anchor, hunk.body), id);
  }

  const picking = (lines: readonly number[], from: number) => ({
    commit: commit.index,
    unit: hunk.id,
    from,
    lines,
    // Named by its rows alone, so the words are found wherever their commit goes.
    origin: JSON.stringify([hunk.path, lines.map((i) => keys[i])]),
  });

  const choose = (lines: readonly number[], from: number) => {
    setOffer(null);
    setPick(lines.length === 0 ? null : picking(lines, from));
  };

  // A gutter drag ends wherever the mouse is let go, even outside the hunk.
  useEffect(() => {
    if (drag === null) return;
    const up = (event: globalThis.MouseEvent) => {
      setDrag(null);
      // The row under the release, which a quick drag reaches before the last move has rendered.
      const under =
        event.target instanceof Node && container.current !== null
          ? rowOf(event.target, container.current)
          : null;
      const to = under ?? drag.to;
      if (drag.from === to) {
        const next = pickRow(visible, pick, drag.from, false);
        choose(next?.lines ?? [], drag.from);
      } else choose(selectionRange(visible, drag.from, to), drag.from);
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  });

  const onGutterDown = (event: MouseEvent, row: number) => {
    if (event.button !== 0) return;
    // A gutter press picks rows; without this it would also start selecting page text.
    event.preventDefault();
    if (event.shiftKey) {
      const next = pickRow(visible, pick, row, true);
      choose(next?.lines ?? [], next?.from ?? row);
      return;
    }
    setDrag({ from: row, to: row });
  };

  // Selecting code is usually for copying it, so it offers a comment rather than picking.
  const onCodeUp = (event: MouseEvent) => {
    // A press on the gutter picks rows itself; an old selection elsewhere is not offered again.
    if (event.target instanceof Element && event.target.closest("[data-gutter]") !== null) return;
    const root = container.current;
    const frame = card.current;
    const selection = window.getSelection();
    if (root === null || frame === null || selection === null || selection.isCollapsed) return;
    const picked = rowsBetween(
      visible,
      rowOf(selection.anchorNode, root),
      rowOf(selection.focusNode, root),
    );
    if (picked === null) return;
    const rects = selection.getRangeAt(0).getClientRects();
    const end = rects[rects.length - 1] ?? selection.getRangeAt(0).getBoundingClientRect();
    const box = frame.getBoundingClientRect();
    setOffer({
      ...picked,
      top: end.top - box.top - 3,
      left: Math.max(8, Math.min(end.right - box.left + 8, box.width - 220)),
    });
  };

  const onRowKey = (event: KeyboardEvent, row: number) => {
    const move = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (move !== 0) {
      const to = stepRow(visible, row, move);
      if (event.shiftKey) {
        const base = pick ?? { from: row, lines: [row] };
        const next = pickRow(visible, base, to, true);
        choose(next?.lines ?? [], next?.from ?? row);
      }
      setFocus(keys[to] ?? null);
      container.current?.querySelector<HTMLElement>(`[data-row="${to}"]`)?.focus();
    } else if (event.key === " ") {
      const next = pickRow(visible, pick, row, event.shiftKey);
      choose(next?.lines ?? [], next?.from ?? row);
    } else if (event.key === "Enter" && covered?.has(row)) {
      openDetails(row);
    } else return;
    event.preventDefault();
  };

  const bracketAt = brackets(shownRows, blocked, concerned, discussed);
  const numberWidth = whole ? "w-[var(--number-w,2rem)]" : "w-[var(--number-w,2.5rem)]";
  // Read by the number columns and by --code-x, so both move together.
  const room: CSSProperties & Record<`--${string}`, string> =
    widest < 1000 ? {} : { "--number-w": `${String(widest).length * 8 + 12}px` };
  const last = pick === null ? null : Math.max(...pick.lines);
  const range = drag === null ? null : new Set(selectionRange(visible, drag.from, drag.to));
  const focused = focus === null ? -1 : keys.indexOf(focus);
  const tabStop = shownSet.has(focused) ? focused : visible[0];

  const post = async (draft: Draft) => {
    if (pick === null) return false;
    const anchor = anchorFor(
      { id: hunk.id, commit: commit.index, body: hunk.body, owners: own },
      pick.lines,
    );
    // The names of the rows, so the comment follows its lines while saves replace the hunk.
    const followed = followable(anchor, named);
    const context = {
      commitMessage: commit.message,
      path: hunk.path,
      lines: snapshotRows(hunk.body, pick.lines),
    };
    const ok = await run(() => api.comment(composeComment(followed, context, draft)));
    if (ok) setPick(null);
    return ok;
  };

  return (
    <div ref={card} className="relative" data-unit={hunk.id} data-whole={whole ?? undefined}>
      {/* A caption over a hairline, set like a figure's: "LINES 36–46 · IN refill". */}
      <div
        data-margin-anchor
        data-caption
        className="meta flex min-h-9 items-center gap-1.5 border-border border-t pt-px text-muted-foreground"
        title={`${hunkHeader(at)} · ${hunk.id}`}
      >
        <span className="font-medium text-foreground/80">
          {hunkTitle(hunk.body, at, visible, whole)}
        </span>
        {scope === null || whole !== null ? null : (
          <span>
            {" "}
            · in <code className="font-mono text-foreground">{scope}</code>
          </span>
        )}
      </div>
      {/* On a phone the code scrolls sideways inside the hunk instead of wrapping to a sliver. */}
      <div className="hunk-paper rounded-md bg-code-paper max-sm:overflow-x-auto max-sm:[container-type:inline-size]">
        <div
          ref={container}
          className="font-mono text-[13px] leading-5 max-sm:w-max max-sm:min-w-full"
          role="listbox"
          aria-multiselectable
          aria-label={`Rows of ${asText(hunk.path)}`}
          data-path={hunk.path}
          data-code-x={whole === null ? "2" : "1"}
          style={room}
          onMouseUp={onCodeUp}
        >
          {shownRows.map((row) => {
            if (row.kind === "gap") {
              const count = row.lines.length;
              const opens = opening(row).length;
              const label = `${count} unchanged line${count === 1 ? "" : "s"}`;
              return (
                <button
                  key={`gap-${keys[row.lines[0] ?? 0]}`}
                  type="button"
                  data-gap={row.edge ?? "middle"}
                  aria-label={opens < count ? `Show ${opens} of ${label}` : `Show ${label}`}
                  className="fold-rule group/fold meta flex h-7 w-full items-center justify-center gap-2 max-sm:sticky max-sm:left-0 max-sm:w-[100cqw] font-sans text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
                  onClick={() => openRows(opening(row))}
                >
                  <span className="relative flex items-center gap-1.5 bg-code-paper px-2.5">
                    <ChevronsUpDownIcon aria-hidden className="size-3" />
                    <span>{label}</span>
                    {opens < count ? <span>· show {opens}</span> : null}
                  </span>
                </button>
              );
            }
            if (row.kind === "fold") {
              return <Fold key={`fold-${keys[row.lines[0] ?? 0]}`} row={row} />;
            }
            const line = hunk.body[row.line];
            if (line === undefined) return null;
            const n = at[row.line];
            const op = row.mine ? line.op : " ";
            const picked = range?.has(row.line) ?? pick?.lines.includes(row.line) ?? false;
            const what = op === "+" ? "Added" : op === "-" ? "Removed" : "Context";
            const mark = covered?.get(row.line);
            // A changed row's signal is a lit rule at the gutter's inner edge, emerald or rose; the
            // row itself takes a faint wash, except in a file added or deleted whole.
            const gutter =
              op === "+"
                ? "shadow-[inset_-2px_0_0_var(--add)]"
                : op === "-"
                  ? "shadow-[inset_-2px_0_0_var(--del)]"
                  : null;
            const bracket = bracketAt.get(row.line);
            const owner = line.op === " " ? undefined : own[line.change];
            // A line an earlier commit wrote is context here; one a later commit removes still stands.
            const earlier = !row.mine && line.op === "+" && owner !== undefined ? owner : null;
            // Said on a changed row only, where it is why two rows can read the same.
            const unended = op !== " " && !line.text.endsWith("\n");
            const indent = indentOf(textOf(line)) + 4;
            const barHere = row.line === last && box === null && drag === null && pick !== null;
            const boxHere = row.line === last && box !== null && pick !== null;
            return (
              <div key={keys[row.line]}>
                <div
                  role="option"
                  aria-selected={picked}
                  data-rid={keys[row.line]}
                  data-draft={drafted.has(row.line) ? "" : undefined}
                  aria-label={`${what} ${n?.new ?? n?.old ?? ""}${earlier === null ? "" : ` (added in commit ${earlier + 1})`}: ${textOf(line).trim() || "blank line"}${mark === undefined ? "" : ` · ${describeMark(mark)}`}${bracket === undefined ? "" : ` · ${bracket.kind}`}${unended ? " · no newline at end" : ""}`}
                  tabIndex={row.line === tabStop ? 0 : -1}
                  data-row={row.line}
                  onKeyDown={(event) => onRowKey(event, row.line)}
                  onFocus={() => setFocus(keys[row.line] ?? null)}
                  onMouseDown={(event) => {
                    if (event.target instanceof Element && event.target.closest("[data-gutter]")) {
                      if (event.altKey && covered?.has(row.line)) {
                        event.preventDefault();
                        openDetails(row.line);
                      } else onGutterDown(event, row.line);
                    }
                  }}
                  onMouseEnter={() => setDrag((d) => (d === null ? d : { ...d, to: row.line }))}
                  data-op={op === " " ? undefined : op}
                  className={cn(
                    "group relative flex outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]",
                    op === "+" && whole === null && "bg-[var(--diff-add-code)]",
                    op === "-" && whole === null && "bg-[var(--diff-del-code)]",
                  )}
                >
                  {fresh.has(row.line) ? (
                    // Keyed by the save, so a row changed twice flashes twice.
                    <span key={rev} data-fresh aria-hidden className="draft-flash" />
                  ) : null}
                  {coverage ? (
                    <span
                      data-coverage={mark?.kind}
                      data-stale={mark?.stale || undefined}
                      className="absolute inset-y-0 left-0 z-10 w-4 select-none"
                    >
                      {mark === undefined ? null : (
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={`Coverage of line ${n?.new}`}
                          className="absolute inset-0 cursor-pointer"
                          onClick={() => openDetails(row.line)}
                        >
                          <span className="cov-bar" />
                        </button>
                      )}
                    </span>
                  ) : null}
                  <span
                    data-gutter
                    className={cn(
                      "relative flex shrink-0 cursor-pointer select-none text-ui text-[var(--gutter-fg)] tabular-nums lining-nums",
                      drafted.has(row.line) ? "draft-gutter" : gutter,
                    )}
                  >
                    {/* To the cell's right, clear of the coverage bar that holds the first 8px. */}
                    <span data-plus className="flex w-6 items-center justify-end max-sm:hidden" />
                    {whole === "added" ? null : (
                      <span className={cn("pr-2 text-right max-sm:hidden", numberWidth)}>
                        {n?.old}
                      </span>
                    )}
                    {whole === "deleted" ? null : (
                      <span className={cn("pr-2 text-right max-sm:hidden", numberWidth)}>
                        {n?.new}
                      </span>
                    )}
                    {/* One column on a phone, of tip numbers: a removal's − says enough. */}
                    <span className="hidden w-[var(--number-w,2.75rem)] pr-2 text-right max-sm:block">
                      {n?.new}
                    </span>
                    {bracket === undefined ? null : (
                      <span
                        aria-hidden
                        data-bracket={bracket.kind}
                        data-open={bracket.open ? "" : undefined}
                        data-close={bracket.close ? "" : undefined}
                      />
                    )}
                  </span>
                  <span
                    title={earlier === null ? undefined : `Added in commit ${earlier + 1}`}
                    className={cn(
                      "wrap-mark relative flex w-5 shrink-0 select-none justify-center",
                      op === "+" && "text-add",
                      op === "-" && "text-del",
                    )}
                  >
                    {op}
                  </span>
                  <span
                    data-code
                    className="min-w-0 flex-1 whitespace-pre-wrap pr-3 [overflow-wrap:anywhere] [tab-size:4] max-sm:whitespace-pre max-sm:[overflow-wrap:normal]"
                    // Wrapped code hangs under its own indent plus four, so it never reads as a new line.
                    style={{ paddingLeft: `${indent}ch`, textIndent: `-${indent}ch` }}
                  >
                    <Code line={line} spans={spans?.[row.line]} changed={changed?.get(row.line)} />
                    {unended ? (
                      <span className="ml-3 select-none font-sans text-caption text-muted-foreground">
                        no newline at end
                      </span>
                    ) : null}
                  </span>
                </div>
                {barHere || boxHere || under?.has(row.line) || threads.has(row.line) ? (
                  // Cards stay in view while the code beside them scrolls sideways on a phone.
                  <MarginNote
                    rows={[
                      ...(about.get(row.line) ?? []),
                      ...(pick !== null && (barHere || boxHere) ? pick.lines : []),
                    ]}
                    className="max-sm:sticky max-sm:left-0 max-sm:w-[100cqw]"
                  >
                    {barHere ? <PickBar onBox={setBox} /> : null}
                    {under?.get(row.line)}
                    {threads.get(row.line)}
                    {boxHere && pick !== null ? (
                      <CommentBox
                        key={`${box}|${boxBody}`}
                        className="my-2 ml-[var(--code-x)] max-w-[760px] max-sm:mx-1"
                        kind={box}
                        initialBody={boxBody ?? ""}
                        // Filed by what was picked, not where it sits, so a new version
                        // finds the words again.
                        draftKey={`pick|${pick.origin}`}
                        label={`${box === "ask" ? "Ask about" : "Flag"} ${describeRows(hunk.body, at, pick.lines)}${pick.changed ? " · the code changed" : ""}`}
                        onCancel={() => setPick(null)}
                        actions={boxActions(post)}
                      />
                    ) : null}
                  </MarginNote>
                ) : null}
                {drawn.has(row.line) ? (
                  // Full width under the rows it draws, scrolling with the code's frame on a phone.
                  <MarginSpan data-drawn className="max-sm:sticky max-sm:left-0 max-sm:w-[100cqw]">
                    {drawn.get(row.line)}
                  </MarginSpan>
                ) : null}
              </div>
            );
          })}
          {unshown > 0 ? (
            <button
              type="button"
              className="fold-rule meta flex h-8 w-full items-center justify-center max-sm:sticky max-sm:left-0 max-sm:w-[100cqw] font-sans text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
              onClick={() => setLimit(cap + MORE_ROWS)}
            >
              <span className="relative flex items-center gap-1.5 bg-code-paper px-2.5">
                <ChevronsUpDownIcon aria-hidden className="size-3" />
                Show {Math.min(MORE_ROWS, unshown)} more of {unshown} lines
              </span>
            </button>
          ) : null}
        </div>
      </div>
      {offer === null ? null : (
        <Button
          size="xs"
          className="absolute z-20 font-sans shadow-sheet"
          style={{ top: offer.top, left: offer.left }}
          // Keeps the selection, so the text stays copyable until the pick replaces it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            choose(offer.lines, offer.from);
            setOffer(null);
            window.getSelection()?.removeAllRanges();
          }}
        >
          <MessageSquarePlusIcon />
          Comment on {describeRows(hunk.body, at, offer.lines).replaceAll("-", "–")}
        </Button>
      )}
      {drawnLoose.length > 0 ? <MarginSpan>{drawnLoose}</MarginSpan> : null}
      {loose.length > 0 ? (
        <MarginNote anchor="block" className="pt-2">
          {loose}
        </MarginNote>
      ) : null}
      {details === null ? null : (
        <CoverageDetails
          row={details}
          hunk={hunk}
          commit={commit.index}
          at={at}
          markAt={markAt}
          onClose={() => setDetails(null)}
          onFlag={(row, line) => {
            setDetails(null);
            setPick(picking([row], row));
            setBox("flag", missingTestDraft(asText(hunk.path), line));
          }}
        />
      )}
    </div>
  );
});

/** The popover a coverage mark opens, one per hunk, hung from the clicked mark. */
function CoverageDetails({
  row,
  hunk,
  commit,
  at,
  markAt,
  onClose,
  onFlag,
}: {
  row: number | null;
  hunk: TextHunk;
  commit: number;
  at: readonly LineNumber[];
  markAt: RefObject<HTMLElement | null>;
  onClose: () => void;
  onFlag: (row: number, line: number) => void;
}) {
  const mark = useCoverage()
    ?.marks.get(hunk.id)
    ?.get(row ?? -1);
  const line = at[row ?? -1]?.new ?? null;
  const shown = row !== null && mark !== undefined && line !== null;
  return (
    <Popover open={shown} onOpenChange={(on) => (on ? undefined : onClose())}>
      <PopoverAnchor virtualRef={markAt} />
      {shown ? (
        <PopoverContent
          side="left"
          collisionPadding={16}
          className="w-80"
          aria-label={`Coverage of ${asText(hunk.path)}:${line}`}
          // The mark itself toggles the popover, so pressing it is not a press outside.
          onInteractOutside={(event) => {
            if (event.target instanceof Node && markAt.current?.contains(event.target))
              event.preventDefault();
          }}
          // Back to the row, unless what the popover did put focus somewhere else.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (document.activeElement === document.body)
              markAt.current?.closest<HTMLElement>("[data-row]")?.focus({ preventScroll: true });
          }}
        >
          <MarkDetails
            mark={mark}
            path={hunk.path}
            line={line}
            commit={commit}
            near={markAt.current ?? document.body}
            onClose={onClose}
            onFlag={() => onFlag(row, line)}
          />
        </PopoverContent>
      ) : null}
    </Popover>
  );
}

type Bracket = {
  readonly kind: "blocker" | "concern" | "thread";
  readonly open: boolean;
  readonly close: boolean;
};

/** Which concerns or threads name each row. */
type Named = Map<number, Set<string>>;

function name(named: Named, rows: readonly number[], id: string): void {
  for (const row of rows) named.set(row, (named.get(row) ?? new Set()).add(id));
}

/**
 * Where a proofreader's mark runs in the gutter: over the shown rows an undecided blocker names,
 * else a concern names, else a thread is about. Each one has its own head: a mark opens where a row
 * brings one the row above lacks, and closes where the row below keeps none of its own. A gap or a
 * fold between rows ends it.
 */
function brackets(
  shown: readonly (Row | Gap)[],
  blocked: Named,
  concerned: Named,
  discussed: Named,
): ReadonlyMap<number, Bracket> {
  const markOf = (row: Row | Gap | undefined) => {
    if (row?.kind !== "line") return null;
    const kinds = [
      ["blocker", blocked],
      ["concern", concerned],
      ["thread", discussed],
    ] as const;
    for (const [kind, named] of kinds) {
      const ids = named.get(row.line);
      if (ids !== undefined) return { kind, ids };
    }
    return null;
  };
  const out = new Map<number, Bracket>();
  shown.forEach((row, i) => {
    const mark = markOf(row);
    if (mark === null || row.kind !== "line") return;
    const above = markOf(shown[i - 1]);
    const below = markOf(shown[i + 1]);
    out.set(row.line, {
      kind: mark.kind,
      open: above?.kind !== mark.kind || [...mark.ids].some((id) => !above.ids.has(id)),
      close: below?.kind !== mark.kind || ![...mark.ids].some((id) => below.ids.has(id)),
    });
  });
  return out;
}
