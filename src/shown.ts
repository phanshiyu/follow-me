/**
 * The plan as the page shows it while a draft lies over it: which row is which, which rows are the
 * draft's own, where a comment's lines are now, and for a reader with only the saved rows, the
 * units and commits they make. Pure.
 */
import { isRowId, isSha, storedHunks } from "./diff.ts";
import { EVERY_COMMIT, linesAt, rowHunks } from "./draft.ts";
import { lineDiff } from "./linediff.ts";
import type {
  Comment,
  CommentPlace,
  Diff,
  DraftHunk,
  FileRows,
  ProjectedCommit,
  Row,
  RowId,
  Sha,
  TextFile,
  TextHunk,
  Unit,
  UnitId,
} from "./types.ts";

export const UNPLACED = "Not in a commit yet";

/** How many rows on each side of a comment are remembered, in case all of its own go. */
const NEAR = 6;

/** The rows of each hunk's body. The hunks are those the rows make, in file order. */
export function hunkRows(rows: readonly Row[], hunks: readonly TextHunk[]): Row[][] {
  let at = 0;
  let old = 0;
  return hunks.map((hunk) => {
    at += hunk.oldStart - old;
    const slice = rows.slice(at, at + hunk.body.length);
    at += hunk.body.length;
    old = hunk.oldStart + hunk.body.filter((line) => line.op !== "+").length;
    return slice;
  });
}

function sameRow(a: Row, b: Row | undefined): boolean {
  if (b === undefined || a.op !== b.op || a.text !== b.text) return false;
  return a.op === " " || (b.op !== " " && a.commit === b.commit);
}

/** A file's hunks with their row ids, and which rows are not as the plan has them. */
export function draftHunks(
  planned: FileRows,
  rows: FileRows,
  hunks: readonly TextHunk[],
): DraftHunk[] {
  const was = new Map(planned.rows.map((row) => [row.id, row]));
  const slices = hunkRows(rows.rows, hunks);
  return hunks.map((hunk, i) => {
    const slice = slices[i] ?? [];
    return {
      ...hunk,
      rows: slice.map((row) => row.id),
      drafted: slice.flatMap((row, n) => (sameRow(row, was.get(row.id)) ? [] : [n])),
    };
  });
}

/** How many lines differ between the planned tip and the draft's; an edited line counts once. */
export function changedLines(planned: FileRows, rows: FileRows): number {
  const before = linesAt(planned.rows, EVERY_COMMIT);
  const after = linesAt(rows.rows, EVERY_COMMIT);
  let total = 0;
  let removed = 0;
  let added = 0;
  for (const edit of [...lineDiff(before, after), { op: "eq" as const }]) {
    if (edit.op === "del") removed += 1;
    else if (edit.op === "ins") added += 1;
    else {
      total += Math.max(removed, added);
      removed = 0;
      added = 0;
    }
  }
  return total;
}

/** An id of the repository's hash that stands for something git does not hold. */
export function placeholder(like: Sha): Sha {
  const zero = "0".repeat(like.length);
  if (!isSha(zero)) throw new Error(`no placeholder for ${like}`);
  return zero;
}

/**
 * The plan's diff and commits with the drafted files' rows in them. A line no commit of the plan
 * has goes to a last commit of its own.
 */
export function draftedFrom(
  diff: Diff,
  commits: readonly ProjectedCommit[],
  files: ReadonlyMap<string, FileRows>,
): { readonly diff: Diff; readonly commits: readonly ProjectedCommit[] } {
  const textFiles = new Map(diff.textFiles);
  const units = new Map<UnitId, Unit>(diff.units);
  const replaced = new Set<UnitId>();
  const taken = commits.map((): { unit: UnitId; changes: number[] }[] => []);
  const unplaced: { unit: UnitId; changes: number[] }[] = [];
  for (const file of files.values()) {
    const { path } = file;
    const old = textFiles.get(path);
    for (const unit of diff.units.values()) {
      if (unit.kind === "hunk" && unit.path === path) replaced.add(unit.id);
    }
    const lines = file.rows.flatMap((row) => (row.op === "+" ? [] : [row.text]));
    const bytes = linesAt(file.rows, EVERY_COMMIT).join("");
    const entry = { mode: "100644" as const, blob: placeholder(diff.tip) };
    const base = old !== undefined ? old.base : lines.length > 0 ? { entry, lines } : null;
    const tip = bytes === "" ? null : { entry: old?.tip?.entry ?? entry, bytes };
    const hunks = storedHunks({ path, hunks: rowHunks(file.rows) }, base?.lines ?? []);
    if (typeof hunks === "string" || (base === null && tip === null)) continue;
    const next: TextFile = { path, base, tip, hunks };
    textFiles.set(path, next);
    const slices = hunkRows(file.rows, hunks);
    hunks.forEach((hunk, i) => {
      const rows = (slices[i] ?? []).map((row) => row.id);
      const shown: DraftHunk = { ...hunk, rows, drafted: [] };
      units.set(hunk.id, shown);
      const owned = new Map<number, number[]>();
      let change = 0;
      for (const row of slices[i] ?? []) {
        if (row.op === " ") continue;
        const owner = Math.min(row.commit ?? commits.length, commits.length);
        owned.set(owner, [...(owned.get(owner) ?? []), change]);
        change += 1;
      }
      for (const [owner, changes] of owned) {
        (taken[owner] ?? unplaced).push({ unit: hunk.id, changes });
      }
    });
  }
  const kept = new Set<UnitId>([...textFiles.values()].flatMap((f) => f.hunks.map((h) => h.id)));
  for (const id of replaced) if (!kept.has(id)) units.delete(id);
  const refsOf = (list: (typeof taken)[number]) =>
    list.map(({ unit, changes }) => ({ unit, select: { kind: "lines" as const, changes } }));
  const next = commits.map((commit, k) => ({
    ...commit,
    refs: [...commit.refs.filter((ref) => !replaced.has(ref.unit)), ...refsOf(taken[k] ?? [])],
  }));
  if (unplaced.length > 0) {
    next.push({ index: commits.length, message: UNPLACED, refs: refsOf(unplaced), changes: [] });
  }
  return { diff: { ...diff, units, textFiles }, commits: next };
}

/** The row ids a unit carries, when it is one of a draft's. */
export function idsOfUnit(unit: Unit | undefined): readonly RowId[] | undefined {
  return unit !== undefined && "rows" in unit && Array.isArray(unit.rows)
    ? unit.rows.filter(isRowId)
    : undefined;
}

/** The draft's units in place of the plan's hunks of the files it touches. */
export function shownUnits(
  units: ReadonlyMap<UnitId, Unit>,
  files: readonly { readonly path: string; readonly units: readonly TextHunk[] }[],
): Map<UnitId, Unit> {
  const drafted = new Set(files.map((file) => file.path));
  const shown = new Map(
    [...units].filter(([, unit]) => unit.kind !== "hunk" || !drafted.has(unit.path)),
  );
  for (const file of files) for (const unit of file.units) shown.set(unit.id, unit);
  return shown;
}

/** The ids of rows picked by body index, and those around them, nearest first. */
export function rowsAround(
  ids: readonly RowId[],
  offsets: readonly number[],
): { readonly rows: readonly RowId[]; readonly near: readonly RowId[] } {
  const picked = new Set(offsets);
  const first = Math.min(...offsets);
  const last = Math.max(...offsets);
  const near: number[] = [];
  for (let step = 1; step <= NEAR; step++) {
    for (const at of [last + step, first - step]) {
      if (at >= 0 && at < ids.length && !picked.has(at)) near.push(at);
    }
  }
  const named = (at: readonly number[]) => at.flatMap((i) => ids[i] ?? []);
  return { rows: named(offsets), near: named(near) };
}

/** What a comment's snapshot says a row was, without the mark or line ending it may carry. */
function reads(snapshot: string, text: string): boolean {
  const line = text.replace(/\r?\n$/, "");
  return snapshot === line || snapshot.slice(1) === line;
}

type Shown = {
  readonly units: ReadonlyMap<UnitId, Unit>;
  /** The row ids of a shown hunk. */
  readonly idsOf: (hunk: UnitId) => readonly RowId[] | undefined;
  readonly commits: readonly Pick<ProjectedCommit, "refs">[];
};

/** The commit a place belongs to: the one it was in while that still takes any of it. */
function commitFor(shown: Shown, unit: TextHunk, changes: readonly number[], was: number): number {
  const takes = (k: number): readonly number[] | null => {
    const ref = shown.commits[k]?.refs.find((r) => r.unit === unit.id);
    if (ref === undefined) return null;
    return ref.select.kind === "lines" ? ref.select.changes : changes;
  };
  const owns = (k: number) => takes(k)?.some((n) => changes.includes(n)) === true;
  if (changes.length === 0 ? takes(was) !== null : owns(was)) return was;
  const found = shown.commits.findIndex((_, k) =>
    changes.length === 0 ? takes(k) !== null : owns(k),
  );
  return found === -1 ? was : found;
}

/**
 * Where a comment's lines are in what is shown, or null when they are where it was made. plan
 * gives the row ids of the plan's own hunks, for a comment made before there was a draft.
 */
export function placeAnchor(
  comment: Pick<Comment, "anchor" | "context">,
  plan: ReadonlyMap<UnitId, readonly RowId[]>,
  shown: Shown,
): CommentPlace | null {
  const { anchor, context } = comment;
  if (anchor.kind !== "hunk" || context.path === null) return null;
  const { offsets } = anchor;
  const known = plan.get(anchor.unit);
  const around =
    anchor.rows !== undefined
      ? { rows: anchor.rows, near: anchor.near ?? [] }
      : known === undefined || offsets === undefined
        ? null
        : rowsAround(known, offsets);
  const still = shown.units.get(anchor.unit);
  const ids = around?.rows ?? known;
  if (ids === undefined) return null;
  // The same unit with the same rows under the same picks has not moved.
  const here = shown.idsOf(anchor.unit);
  if (still !== undefined && (offsets ?? []).every((o, i) => here?.[o] === ids[i])) {
    if (offsets !== undefined || here !== undefined) return null;
  }
  const hunks = [...shown.units.values()].flatMap((u) =>
    u.kind === "hunk" && u.path === context.path ? [u] : [],
  );
  const holding = (wanted: readonly RowId[]) => {
    let best: { unit: TextHunk; offsets: number[] } | null = null;
    for (const unit of hunks) {
      const found = (shown.idsOf(unit.id) ?? []).flatMap((id, i) =>
        wanted.includes(id) ? [i] : [],
      );
      if (found.length > (best?.offsets.length ?? 0)) best = { unit, offsets: found };
    }
    return best;
  };
  let at = holding(ids);
  let changed = at === null || at.offsets.length < ids.length;
  for (const id of at === null ? (around?.near ?? []) : []) {
    at = holding([id]);
    if (at !== null) break;
  }
  if (at === null) return null;
  const { unit } = at;
  const lines = at.offsets.flatMap((i) => unit.body[i] ?? []);
  const said = context.lines ?? [];
  changed ||=
    said.length === lines.length && lines.some((line, i) => !reads(said[i] ?? "", line.text));
  const changes = lines.flatMap((line) => (line.op === " " ? [] : [line.change]));
  const commit = commitFor(shown, unit, changes, anchor.commit);
  return { unit: unit.id, commit, changes, offsets: at.offsets, changed };
}

/** The row ids the plan has for each of its hunks. */
export function planHunkRows(
  files: Iterable<{ readonly hunks: readonly TextHunk[]; readonly rows: FileRows }>,
): Map<UnitId, readonly RowId[]> {
  const ids = new Map<UnitId, readonly RowId[]>();
  for (const { hunks, rows } of files) {
    const slices = hunkRows(rows.rows, hunks);
    hunks.forEach((hunk, i) => {
      ids.set(
        hunk.id,
        (slices[i] ?? []).map((row) => row.id),
      );
    });
  }
  return ids;
}
