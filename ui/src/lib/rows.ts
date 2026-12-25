// How a hunk reads inside one commit: which rows are its own change, which are context, which fold
// away to the commit that brings them, and the file line numbers each row carries. Pure.

import { asText } from "./bytes.ts";
import type { HunkLine, ProjectedCommit, TextHunk, Unit, UnitId } from "./wire.ts";

export type Row =
  | { readonly kind: "line"; readonly line: number; readonly mine: boolean }
  | {
      readonly kind: "fold";
      readonly lines: readonly number[];
      /** The first of the commits that bring these lines, and all of them in order. */
      readonly commit: number;
      readonly commits: readonly number[];
    };

export type LineNumber = { readonly old: number | null; readonly new: number | null };

/** The commit that owns each change index, per unit. A "rest" ref owns what no other ref takes. */
export function ownership(commits: readonly ProjectedCommit[]): Map<UnitId, Map<number, number>> {
  const owners = new Map<UnitId, Map<number, number>>();
  for (const commit of commits) {
    for (const ref of commit.refs) {
      if (ref.select.kind !== "lines") continue;
      const byChange = owners.get(ref.unit) ?? new Map<number, number>();
      for (const change of ref.select.changes) byChange.set(change, commit.index);
      owners.set(ref.unit, byChange);
    }
  }
  return owners;
}

/** Owning commit per change index of one hunk, undefined for a line nobody owns. */
export function ownersOf(
  hunk: TextHunk,
  owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>,
): (number | undefined)[] {
  const byChange = owners.get(hunk.id);
  return Array.from({ length: hunk.changeCount }, (_, c) => byChange?.get(c));
}

/**
 * How a hunk reads in one commit. The commit's own lines are the change. Lines earlier commits
 * added are now part of the file and read as context; lines they removed are gone. Lines later
 * commits remove are still there as context, and lines later commits add fold into one row per
 * run, however many commits bring it.
 */
export function rowsOf(
  body: readonly HunkLine[],
  owners: readonly (number | undefined)[],
  commit: number,
): Row[] {
  const rows: Row[] = [];
  body.forEach((line, i) => {
    const owner = line.op === " " ? undefined : owners[line.change];
    if (line.op === " " || owner === undefined || owner === commit) {
      rows.push({ kind: "line", line: i, mine: owner === commit });
      return;
    }
    const later = owner > commit;
    if (line.op === "-" ? later : !later) {
      rows.push({ kind: "line", line: i, mine: false });
      return;
    }
    if (line.op === "-") return;
    const last = rows.at(-1);
    if (last?.kind !== "fold") {
      rows.push({ kind: "fold", lines: [i], commit: owner, commits: [owner] });
      return;
    }
    const commits = last.commits.includes(owner)
      ? last.commits
      : [...last.commits, owner].sort((a, b) => a - b);
    rows[rows.length - 1] = {
      kind: "fold",
      lines: [...last.lines, i],
      commit: Math.min(last.commit, owner),
      commits,
    };
  });
  return rows;
}

/** "3 lines arrive in commit" and which: "4", "4–9", or "4–6, 9" with every gap told. */
export function arrival(row: Extract<Row, { kind: "fold" }>): { says: string; which: string } {
  const { lines, commits } = row;
  const count = `${lines.length} line${lines.length === 1 ? " arrives" : "s arrive"}`;
  const which = ranges(commits.map((c) => c + 1)).replaceAll("-", "–");
  return { says: `${count} in commit${commits.length === 1 ? "" : "s"}`, which };
}

/** Unchanged rows folded away in one commit's reading, shown as one row that opens them. */
export type Gap = {
  readonly kind: "gap";
  readonly lines: readonly number[];
  /** A gap at the top or bottom of the hunk opens a few rows at a time, from the change outward. */
  readonly edge: "top" | "bottom" | null;
};

/** Context this close to a kept row stays, as git's own three lines do. */
const NEAR = 3;
/** Shorter runs stay: folding them would cost as much reading as it saves. */
const MIN_GAP = 6;
/** How many rows an edge gap opens per press. */
export const GAP_STEP = 10;

/**
 * A commit's rows with long runs of unchanged context folded into gaps. The commit's own rows,
 * the folds to later commits and the rows in `keep` (threads, concerns, refs, the pick) stay, with
 * three rows around each; rows in `open` were opened by the reader and stay too.
 */
export function foldContext(
  rows: readonly Row[],
  keep: ReadonlySet<number>,
  open: ReadonlySet<number>,
): (Row | Gap)[] {
  const anchored = rows.map(
    (r) => r.kind === "fold" || (r.kind === "line" && (r.mine || keep.has(r.line))),
  );
  if (!anchored.includes(true)) return [...rows];
  const distance = rows.map(() => Number.POSITIVE_INFINITY);
  let last = Number.NEGATIVE_INFINITY;
  rows.forEach((_, i) => {
    if (anchored[i] === true) last = i;
    distance[i] = i - last;
  });
  let next = Number.POSITIVE_INFINITY;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (anchored[i] === true) next = i;
    distance[i] = Math.min(distance[i] ?? next - i, next - i);
  }
  const out: (Row | Gap)[] = [];
  let run: { kind: "line"; line: number; mine: boolean }[] = [];
  const flush = (end: number) => {
    if (run.length >= MIN_GAP) {
      const start = end - run.length;
      const edge = start === 0 ? "top" : end === rows.length ? "bottom" : null;
      out.push({ kind: "gap", lines: run.map((r) => r.line), edge });
    } else out.push(...run);
    run = [];
  };
  rows.forEach((row, i) => {
    const far =
      row.kind === "line" && !open.has(row.line) && (distance[i] ?? 0) > NEAR && !anchored[i];
    if (far && row.kind === "line") run.push(row);
    else {
      flush(i);
      out.push(row);
    }
  });
  flush(rows.length);
  return out;
}

/** A hunk longer than this many rows shows FIRST_ROWS, then more per press. */
export const LONG_HUNK = 150;
export const FIRST_ROWS = 80;

/** The rows one press on a gap opens: all of a middle gap, the next ten of an edge one. */
export function opening(gap: Gap): readonly number[] {
  if (gap.edge === null || gap.lines.length <= GAP_STEP + MIN_GAP - 1) return gap.lines;
  return gap.edge === "top" ? gap.lines.slice(-GAP_STEP) : gap.lines.slice(0, GAP_STEP);
}

/**
 * File line numbers of every hunk row, 1-based: old in the base, new in the branch tip. These are
 * the numbers a merge request shows against the same base. A hunk's tip start is its base start
 * shifted by what earlier hunks of the same file add or remove.
 */
export function lineNumbers(units: readonly Unit[]): Map<UnitId, LineNumber[]> {
  const numbers = new Map<UnitId, LineNumber[]>();
  const hunks = units.flatMap((u) => (u.kind === "hunk" ? [u] : []));
  const shift = new Map<string, number>();
  for (const hunk of [...hunks].sort((a, b) => a.oldStart - b.oldStart)) {
    let oldLine = hunk.oldStart + 1;
    let newLine = hunk.oldStart + 1 + (shift.get(hunk.path) ?? 0);
    numbers.set(
      hunk.id,
      hunk.body.map((line) => {
        if (line.op === "-") return { old: oldLine++, new: null };
        if (line.op === "+") return { old: null, new: newLine++ };
        return { old: oldLine++, new: newLine++ };
      }),
    );
    const delta = hunk.body.reduce((d, l) => d + (l.op === "+" ? 1 : l.op === "-" ? -1 : 0), 0);
    shift.set(hunk.path, (shift.get(hunk.path) ?? 0) + delta);
  }
  return numbers;
}

/** The largest line number among each file's hunks, so their number columns are one width. */
export function widestNumbers(
  units: readonly Unit[],
  numbers: ReadonlyMap<UnitId, readonly LineNumber[]>,
): Map<string, number> {
  const widest = new Map<string, number>();
  for (const unit of units) {
    if (unit.kind !== "hunk") continue;
    const most = (numbers.get(unit.id) ?? []).reduce(
      (top, n) => Math.max(top, n.old ?? 0, n.new ?? 0),
      widest.get(unit.path) ?? 0,
    );
    widest.set(unit.path, most);
  }
  return widest;
}

/** A whole file shown in one commit: every shown row is that commit's addition, or removal. */
export function wholeFile(
  body: readonly HunkLine[],
  rows: readonly (Row | Gap)[],
): "added" | "deleted" | null {
  if (rows.length === 0 || !rows.every((r) => r.kind === "line" && r.mine)) return null;
  if (body.every((l) => l.op === "+")) return "added";
  if (body.every((l) => l.op === "-")) return "deleted";
  return null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * A hunk's title in words: "Lines 20–25", "Old lines 3–8" when only removals show, "New file · 60
 * lines" or "Deleted · 8 lines". The @@ header stays for the tooltip.
 */
export function hunkTitle(
  body: readonly HunkLine[],
  numbers: readonly LineNumber[],
  shown: readonly number[],
  whole: "added" | "deleted" | null,
): string {
  if (whole === "added") return `New file · ${plural(shown.length, "line")}`;
  if (whole === "deleted") return `Deleted · ${plural(shown.length, "line")}`;
  const span = (ns: readonly number[]) => {
    const lo = Math.min(...ns);
    const hi = Math.max(...ns);
    return lo === hi ? `${lo}` : `${lo}–${hi}`;
  };
  const tip = shown.flatMap((i) => (body[i]?.op === "-" ? [] : [numbers[i]?.new ?? []].flat()));
  if (tip.length > 0) return `${tip.length === 1 ? "Line" : "Lines"} ${span(tip)}`;
  const base = shown.flatMap((i) => [numbers[i]?.old ?? []].flat());
  if (base.length > 0) return `${base.length === 1 ? "Old line" : "Old lines"} ${span(base)}`;
  return "";
}

const DECLARATION =
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|def|fn|func|interface|struct|enum|impl|trait|module)\s+([\p{L}_$][\p{L}\p{N}_$]*)/u;

/** The function or class a row sits in: the nearest declaration at or above it, removals skipped. */
export function scopeOf(body: readonly HunkLine[], last: number): string | null {
  for (let i = last; i >= 0; i -= 1) {
    const line = body[i];
    if (line === undefined || line.op === "-") continue;
    const name = DECLARATION.exec(asText(line.text))?.[1];
    if (name !== undefined) return name;
  }
  return null;
}

/** "17", "17-18" or "17-18, 20": ascending numbers with runs collapsed. */
function ranges(ns: readonly number[]): string {
  const parts: [number, number][] = [];
  for (const n of ns) {
    const last = parts.at(-1);
    if (last !== undefined && n === last[1] + 1) last[1] = n;
    else parts.push([n, n]);
  }
  return parts.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(", ");
}

/**
 * How a comment names its rows: tip numbers, removed rows by their base number. "line 4",
 * "lines 4-5", "lines 4-5, old 3", "old line 3".
 */
export function describeRows(
  body: readonly HunkLine[],
  numbers: readonly LineNumber[],
  rows: readonly number[],
): string {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  const added: number[] = [];
  const removed: number[] = [];
  for (const i of sorted) {
    const at = numbers[i];
    if (body[i]?.op === "-") {
      if (at?.old != null) removed.push(at.old);
    } else if (at?.new != null) added.push(at.new);
  }
  const many = added.length + removed.length > 1;
  const parts: string[] = [];
  if (added.length > 0) parts.push(`${many ? "lines" : "line"} ${ranges(added)}`);
  if (removed.length > 0) {
    const label = added.length > 0 ? "old" : many ? "old lines" : "old line";
    parts.push(`${label} ${ranges(removed)}`);
  }
  return parts.join(", ");
}

/** Lines changed in one commit: added and removed rows it owns. */
export function commitStats(
  commit: ProjectedCommit,
  units: ReadonlyMap<UnitId, Unit>,
  owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>,
): { readonly added: number; readonly removed: number } {
  let added = 0;
  let removed = 0;
  for (const ref of commit.refs) {
    const unit = units.get(ref.unit);
    if (unit?.kind !== "hunk") continue;
    const own = ownersOf(unit, owners);
    for (const line of unit.body) {
      if (line.op === " " || own[line.change] !== commit.index) continue;
      if (line.op === "+") added += 1;
      else removed += 1;
    }
  }
  return { added, removed };
}

/**
 * A name for each row of a hunk that stays with its line while rows come and go around it: a line
 * the base holds by its number there, an added one by the base line it comes before and its words.
 * Two hunks of a file cover different base lines, so no name of one is a name in the other.
 */
export function rowKeys(body: readonly HunkLine[], oldStart: number): string[] {
  let old = oldStart;
  const added = new Map<string, number>();
  return body.map((line) => {
    if (line.op !== "+") return `o${old++}`;
    const place = `${old}:${line.text}`;
    const n = added.get(place) ?? 0;
    added.set(place, n + 1);
    return `+${n}:${place}`;
  });
}
