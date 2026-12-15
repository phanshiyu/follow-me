import { ArrowDownIcon, ChevronsUpDownIcon, MessageSquarePlusIcon, PlusIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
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
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { api } from "../lib/api.ts";
import { hunkHeader } from "../lib/commit.ts";
import { type BoxKind, composeComment, type Draft } from "../lib/compose.ts";
import { describeMark, missingTestDraft } from "../lib/coverage.ts";
import { intraline, markChanged, pairChanges, type Range, type Span } from "../lib/highlight.ts";
import { isOfferThread } from "../lib/offers.ts";
import { placeRef } from "../lib/refs.ts";
import {
  describeRows,
  foldContext,
  hunkTitle,
  type LineNumber,
  opening,
  ownersOf,
  type Row,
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
import { around, onUnfold } from "../lib/unfold.ts";
import { useSpans } from "../lib/useSpans.ts";
import type { HunkLine, ProjectedCommit, TextHunk } from "../lib/wire.ts";
import { scrollToCommit, useCoverage, usePage } from "../page.tsx";
import { useDerived, usePlacements, useReview } from "../store.tsx";
import { ConcernCard } from "./Cards.tsx";
import { CarriedCard } from "./Carried.tsx";
import { type BoxAction, CommentBox } from "./CommentBox.tsx";
import { MarkDetails } from "./Coverage.tsx";
import { MarginNote } from "./Margin.tsx";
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

const textOf = (line: HunkLine) => line.text.replace(/\n$/, "");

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

function folded(count: number): string {
  return `${count} line${count === 1 ? "" : "s"} arrive${count === 1 ? "s" : ""} in commit`;
}

/** A hunk longer than this many rows renders FIRST_ROWS, then MORE_ROWS per press. */
const LONG_HUNK = 150;
const FIRST_ROWS = 80;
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

/**
 * The rows a commit never folds away in a hunk: under a thread, a concern, a carried thread or a
 * card, written by a ref in the agent's words, or picked.
 */
function useKept(
  hunk: TextHunk,
  commit: ProjectedCommit,
  under: ReadonlyMap<number, ReactNode> | undefined,
  pick: { readonly lines: readonly number[] } | null,
): ReadonlySet<number> {
  const { state } = useReview();
  const { units, owners, numbers } = useDerived();
  const placements = usePlacements();
  const refRows = useMemo(() => {
    const rows = new Set<number>();
    const refs = state.comments.flatMap((c) => [
      ...(c.refs ?? []),
      ...(c.replies ?? []).flatMap((r) => r.refs ?? []),
    ]);
    for (const ref of refs) {
      const placed = placeRef(ref, state.anchor.tip, state.commits, units, owners, numbers);
      if (placed.kind !== "on") continue;
      for (const t of placed.targets)
        if (t.unit === hunk.id && t.commit === commit.index) rows.add(t.row);
    }
    return rows;
  }, [state.comments, state.anchor.tip, state.commits, units, owners, numbers, hunk.id, commit]);
  const kept = new Set<number>([...refRows, ...(pick?.lines ?? []), ...(under?.keys() ?? [])]);
  for (const comment of state.comments) {
    const { anchor } = comment;
    if (anchor.kind !== "hunk" || anchor.unit !== hunk.id || anchor.commit !== commit.index)
      continue;
    for (const row of rowsOfAnchor(anchor, hunk.body)) kept.add(row);
  }
  for (const placed of placements) {
    if (placed.commit === commit.index && placed.unit === hunk.id && placed.row !== null)
      kept.add(placed.row);
  }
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
  const hold = (event: MouseEvent) => event.preventDefault();
  return (
    <div className="flex h-7 items-center gap-1.5 bg-sky-500/5 pl-[var(--code-x)] font-sans shadow-[inset_3px_0_0] shadow-sky-500">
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
      <span aria-hidden className="ml-1 hidden text-muted-foreground text-xs sm:inline">
        or press <kbd className="font-mono">a</kbd> · <kbd className="font-mono">f</kbd>
      </span>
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
export function Hunk({
  hunk,
  commit,
  under,
}: {
  hunk: TextHunk;
  commit: ProjectedCommit;
  /** Cards that sit under a row, keyed by body index, besides the threads this hunk places. */
  under?: ReadonlyMap<number, ReactNode>;
}) {
  const { state, run } = useReview();
  const { owners, numbers } = useDerived();
  const placements = usePlacements();
  const { pick: pagePick, setPick, box, boxBody, setBox } = usePage();
  const spans = useSpans(hunk);
  const coverage = useCoverage();
  const covered = coverage?.marks.get(hunk.id);
  const own = ownersOf(hunk, owners);
  const rows = rowsOf(hunk.body, own, commit.index);
  const changed = useMemo(
    () => intralineMarks(hunk.body, rowsOf(hunk.body, ownersOf(hunk, owners), commit.index)),
    [hunk, owners, commit.index],
  );
  const pick = pagePick?.unit === hunk.id && pagePick.commit === commit.index ? pagePick : null;
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const [limit, setLimit] = useState(FIRST_ROWS);
  const openRows = useCallback(
    (lines: readonly number[]) => setOpened((before) => new Set([...before, ...lines])),
    [],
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
  const keep = useKept(hunk, commit, under, pick);
  const allRows = foldContext(rows, keep, opened);
  // A long hunk renders its first rows and the rest on request, never hiding a row that matters.
  const lastKept = allRows.findLastIndex((r) => r.kind === "line" && keep.has(r.line));
  const cap = allRows.length > LONG_HUNK ? Math.max(limit, lastKept + 4) : allRows.length;
  const shownRows = allRows.slice(0, cap);
  const unshown = allRows.length - shownRows.length;
  const visible = shownRows.flatMap((r) => (r.kind === "line" ? [r.line] : []));
  const at: readonly LineNumber[] = numbers.get(hunk.id) ?? [];
  const first = rows.find((r) => r.kind === "line" && r.mine);
  const scope = first?.kind === "line" ? scopeOf(hunk.body, first.line) : null;
  const whole = wholeFile(hunk.body, shownRows);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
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
  for (const comment of state.comments) {
    const { anchor } = comment;
    if (anchor.kind !== "hunk" || anchor.unit !== hunk.id || anchor.commit !== commit.index)
      continue;
    if (isOfferThread(commit, comment)) continue;
    const card = <ThreadCard key={comment.id} comment={comment} />;
    const named = rowsOfAnchor(anchor, hunk.body);
    const row = lastShown(named, shownSet);
    if (row === null) loose.push(card);
    else {
      threads.set(row, [...(threads.get(row) ?? []), card]);
      tell(row, named);
    }
  }
  for (const placed of placements) {
    if (placed.commit !== commit.index || placed.unit !== hunk.id) continue;
    const card = <CarriedCard key={placed.comment.id} placement={placed} />;
    if (placed.row === null) loose.push(card);
    else {
      threads.set(placed.row, [...(threads.get(placed.row) ?? []), card]);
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
  // Your threads' rows and the rows of a concern still on the table carry the amber bar.
  const marked = new Set([
    ...state.comments.flatMap((c) =>
      c.anchor.kind === "hunk" && c.anchor.unit === hunk.id && c.anchor.commit === commit.index
        ? rowsOfAnchor(c.anchor, hunk.body)
        : [],
    ),
    ...(commit.concerns ?? []).flatMap((k) =>
      k.unit === hunk.id && state.concerns.find((d) => d.concern === k.id)?.decision !== "dismissed"
        ? bodyIndexes(hunk.body, k.lines ?? [])
        : [],
    ),
  ]);

  const choose = (lines: readonly number[], from: number) => {
    setOffer(null);
    setPick(lines.length === 0 ? null : { commit: commit.index, unit: hunk.id, from, lines });
  };

  // A gutter drag ends wherever the mouse is let go, even outside the hunk.
  useEffect(() => {
    if (drag === null) return;
    const up = () => {
      setDrag(null);
      if (drag.from === drag.to) {
        const next = pickRow(visible, pick, drag.from, false);
        choose(next?.lines ?? [], drag.from);
      } else choose(selectionRange(visible, drag.from, drag.to), drag.from);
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
      top: end.bottom - box.top + 6,
      left: Math.max(8, Math.min(end.right - box.left - 40, box.width - 220)),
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
      setFocus(to);
      container.current?.querySelector<HTMLElement>(`[data-row="${to}"]`)?.focus();
    } else if (event.key === " ") {
      const next = pickRow(visible, pick, row, event.shiftKey);
      choose(next?.lines ?? [], next?.from ?? row);
    } else if (event.key === "Enter" && covered?.has(row)) {
      openDetails(row);
    } else return;
    event.preventDefault();
  };

  const last = pick === null ? null : Math.max(...pick.lines);
  const range = drag === null ? null : new Set(selectionRange(visible, drag.from, drag.to));
  const tabStop = focus !== null && shownSet.has(focus) ? focus : visible[0];

  const post = async (draft: Draft) => {
    if (pick === null) return false;
    const anchor = anchorFor(
      { id: hunk.id, commit: commit.index, body: hunk.body, owners: own },
      pick.lines,
    );
    const context = {
      commitMessage: commit.message,
      path: hunk.path,
      lines: snapshotRows(hunk.body, pick.lines),
    };
    const ok = await run(() => api.comment(composeComment(anchor, context, draft)));
    if (ok) setPick(null);
    return ok;
  };

  return (
    <div
      ref={card}
      className={cn(
        "relative rounded-lg border bg-card",
        whole === "added" && "border-l-[3px] border-l-emerald-500/70",
        whole === "deleted" && "border-l-[3px] border-l-rose-500/70",
      )}
      data-unit={hunk.id}
    >
      <div
        data-margin-anchor
        className="flex items-center gap-1.5 rounded-t-lg border-b bg-muted/50 px-3 py-1 text-muted-foreground text-xs"
        title={`${hunkHeader(at)} · ${hunk.id}`}
      >
        <span className="font-medium text-foreground/80">
          {hunkTitle(hunk.body, at, visible, whole)}
        </span>{" "}
        {scope === null || whole !== null ? null : (
          <span>
            · in <code className="font-mono text-foreground/80">{scope}</code>
          </span>
        )}
      </div>
      {/* On a phone the code scrolls sideways inside the hunk instead of wrapping to a sliver. */}
      <div className="max-sm:overflow-x-auto max-sm:[container-type:inline-size]">
        <div
          ref={container}
          className="font-mono text-[12.5px] leading-5 max-sm:w-max max-sm:min-w-full"
          role="listbox"
          aria-multiselectable
          aria-label={`Rows of ${hunk.path}`}
          data-path={hunk.path}
          data-code-x={whole === null ? "2" : "1"}
          data-cov={coverage === null ? undefined : ""}
          onMouseUp={onCodeUp}
        >
          {shownRows.map((row) => {
            if (row.kind === "gap") {
              const count = row.lines.length;
              const opens = opening(row).length;
              const label = `${count} unchanged line${count === 1 ? "" : "s"}`;
              return (
                <button
                  key={`gap-${row.lines[0]}`}
                  type="button"
                  data-gap={row.edge ?? "middle"}
                  aria-label={opens < count ? `Show ${opens} of ${label}` : `Show ${label}`}
                  className="flex h-5 w-full items-center gap-2 bg-muted/40 text-left font-sans text-muted-foreground text-xs outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
                  onClick={() => openRows(opening(row))}
                >
                  <span className="flex w-[calc(var(--code-x)-20px)] shrink-0 justify-end">
                    <ChevronsUpDownIcon aria-hidden className="size-3.5" />
                  </span>
                  <span>{label}</span>
                  {opens < count ? (
                    <span className="text-muted-foreground/80">· show {opens}</span>
                  ) : null}
                </button>
              );
            }
            if (row.kind === "fold") {
              return (
                // Out of the Tab order: j and k reach that commit, and the rows are the stops here.
                <button
                  key={`fold-${row.lines[0]}`}
                  type="button"
                  tabIndex={-1}
                  title={`Go to commit ${row.commit + 1}`}
                  className="flex h-5 w-full items-center gap-2 bg-muted/40 text-left font-sans text-muted-foreground text-xs outline-none hover:bg-muted hover:text-foreground"
                  onClick={() => scrollToCommit(row.commit)}
                >
                  <span className="flex w-[calc(var(--code-x)-20px)] shrink-0 justify-end">
                    <ArrowDownIcon aria-hidden className="size-3.5" />
                  </span>
                  <span>
                    {folded(row.lines.length)}{" "}
                    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-1 font-medium text-[10px] text-foreground tabular-nums ring-1 ring-border">
                      {row.commit + 1}
                    </span>
                  </span>
                </button>
              );
            }
            const line = hunk.body[row.line];
            if (line === undefined) return null;
            const n = at[row.line];
            const op = row.mine ? line.op : " ";
            const picked = range?.has(row.line) ?? pick?.lines.includes(row.line) ?? false;
            const what = op === "+" ? "Added" : op === "-" ? "Removed" : "Context";
            const mark = covered?.get(row.line);
            // The gutter carries a stronger tint than the code, and gives way to the pick's. A whole
            // file is one long change, so it takes a faint tint and no gutter of its own.
            const gutter =
              picked || whole !== null
                ? null
                : op === "+"
                  ? "bg-[var(--diff-add-gutter)]"
                  : op === "-"
                    ? "bg-[var(--diff-del-gutter)]"
                    : "bg-[var(--gutter-bg)]";
            const owner = line.op === " " ? undefined : own[line.change];
            // A line an earlier commit wrote is context here; one a later commit removes still stands.
            const earlier = !row.mine && line.op === "+" && owner !== undefined ? owner : null;
            const later = !row.mine && line.op === "-" && owner !== undefined ? owner : null;
            const indent = indentOf(textOf(line)) + 4;
            const barHere = row.line === last && box === null && drag === null && pick !== null;
            const boxHere = row.line === last && box !== null && pick !== null;
            return (
              <div key={row.line}>
                <div
                  role="option"
                  aria-selected={picked}
                  aria-label={`${what} ${n?.new ?? n?.old ?? ""}${earlier === null ? "" : ` (added in commit ${earlier + 1})`}: ${line.text.trim() || "blank line"}${mark === undefined ? "" : ` · ${describeMark(mark)}`}`}
                  tabIndex={row.line === tabStop ? 0 : -1}
                  data-row={row.line}
                  data-uncovered={mark?.kind === "uncovered" && op === "+" ? "" : undefined}
                  onKeyDown={(event) => onRowKey(event, row.line)}
                  onFocus={() => setFocus(row.line)}
                  onMouseDown={(event) => {
                    if (event.target instanceof Element && event.target.closest("[data-gutter]")) {
                      onGutterDown(event, row.line);
                    }
                  }}
                  onMouseEnter={() => setDrag((d) => (d === null ? d : { ...d, to: row.line }))}
                  className={cn(
                    "group relative flex outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]",
                    op === "+" &&
                      (whole === null ? "bg-[var(--diff-add-code)]" : "bg-[var(--diff-add-whole)]"),
                    op === "-" &&
                      (whole === null ? "bg-[var(--diff-del-code)]" : "bg-[var(--diff-del-whole)]"),
                    marked.has(row.line) && "shadow-[inset_3px_0_0] shadow-amber-500/70",
                    picked && "bg-sky-500/20 shadow-[inset_3px_0_0] shadow-sky-500",
                  )}
                >
                  {coverage === null ? null : (
                    <span
                      data-coverage={mark?.kind}
                      data-stale={mark?.stale || undefined}
                      className={cn("relative w-2 shrink-0 select-none", gutter)}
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
                  )}
                  <span
                    data-gutter
                    className={cn(
                      "flex shrink-0 cursor-pointer select-none text-[var(--gutter-fg)]",
                      gutter,
                    )}
                  >
                    <span className="flex w-6 items-center justify-center max-sm:hidden">
                      <span
                        aria-hidden
                        className="hidden size-4 items-center justify-center rounded bg-sky-600 text-white group-hover:flex group-focus-visible:flex"
                      >
                        <PlusIcon className="size-3" />
                      </span>
                    </span>
                    {whole === "added" ? null : (
                      <span className="w-10 pr-2 text-right max-sm:hidden">
                        {n?.old ?? (earlier === null ? "" : "·")}
                      </span>
                    )}
                    {whole === "deleted" ? null : (
                      <span className="w-10 pr-2 text-right max-sm:hidden">
                        {n?.new ?? (later === null ? "" : "·")}
                      </span>
                    )}
                    {/* One column on a phone: the tip number, or the base one for a removal. */}
                    <span className="hidden w-9 pr-2 text-right max-sm:block">
                      {n?.new ?? n?.old ?? ""}
                    </span>
                  </span>
                  <span
                    title={earlier === null ? undefined : `Added in commit ${earlier + 1}`}
                    className={cn(
                      "wrap-mark relative flex w-5 shrink-0 select-none justify-center",
                      op === "+" && "text-emerald-700 dark:text-emerald-400",
                      op === "-" && "text-rose-700 dark:text-rose-400",
                    )}
                  >
                    {earlier === null ? (
                      op
                    ) : (
                      <span
                        aria-hidden
                        className="mt-2 size-1 rounded-full bg-[var(--gutter-fg)]/60"
                      />
                    )}
                  </span>
                  <span
                    data-code
                    className="min-w-0 flex-1 whitespace-pre-wrap pr-3 [overflow-wrap:anywhere] [tab-size:4] max-sm:whitespace-pre max-sm:[overflow-wrap:normal]"
                    // Wrapped code hangs under its own indent plus four, so it never reads as a new line.
                    style={{ paddingLeft: `${indent}ch`, textIndent: `-${indent}ch` }}
                  >
                    <Code line={line} spans={spans?.[row.line]} changed={changed.get(row.line)} />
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
                        draftKey={`pick|${commit.index}|${hunk.id}|${pick.lines.join(",")}`}
                        label={`${box === "ask" ? "Ask about" : "Flag"} ${describeRows(hunk.body, at, pick.lines)}`}
                        onCancel={() => setPick(null)}
                        actions={boxActions(post)}
                      />
                    ) : null}
                  </MarginNote>
                ) : null}
              </div>
            );
          })}
          {unshown > 0 ? (
            <button
              type="button"
              className="flex w-full items-center h-7 gap-2 border-t bg-muted/40 text-left font-sans text-muted-foreground text-xs outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
              onClick={() => setLimit(cap + MORE_ROWS)}
            >
              <span className="flex w-[calc(var(--code-x)-20px)] shrink-0 justify-end">
                <ChevronsUpDownIcon aria-hidden className="size-3.5" />
              </span>
              Show {Math.min(MORE_ROWS, unshown)} more of {unshown} lines
            </button>
          ) : null}
        </div>
      </div>
      {offer === null ? null : (
        <Button
          size="xs"
          className="absolute z-20 font-sans shadow-md"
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
      {loose.length > 0 ? (
        <MarginNote anchor="block" className="border-t px-1 pb-1">
          {loose}
        </MarginNote>
      ) : null}
      <CoverageDetails
        row={details}
        hunk={hunk}
        commit={commit.index}
        at={at}
        markAt={markAt}
        onClose={() => setDetails(null)}
        onFlag={(row, line) => {
          setDetails(null);
          setPick({ commit: commit.index, unit: hunk.id, from: row, lines: [row] });
          setBox("flag", missingTestDraft(hunk.path, line));
        }}
      />
    </div>
  );
}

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
          align="start"
          side="bottom"
          className="w-80"
          aria-label={`Coverage of ${hunk.path}:${line}`}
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
