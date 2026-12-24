/**
 * Where each line of a working draft belongs. A file is its rows: every line that base or any
 * commit holds, in order. A save is a line diff from the planned tip to the file on disk, folded
 * into the rows, so each commit's content stays readable off them. Pure.
 */
import { isRowId } from "./diff.ts";
import { lineDiff } from "./linediff.ts";
import type {
  FileRows,
  HunkId,
  Line,
  RepoPath,
  Row,
  RowId,
  StoredHunk,
  TextFile,
} from "./types.ts";

/** A working tree file past either limit, or holding a NUL byte, is named but never placed. */
export const MAX_FILE_BYTES = 1_000_000;
export const MAX_FILE_LINES = 20_000;

/** A commit index past every commit: what stands once everything is applied. */
export const EVERY_COMMIT = Number.MAX_SAFE_INTEGER;

/** How far a new line looks for a changed neighbour: the context a hunk shows. */
const NEAR = 3;
/** How many later lines a removed one is compared with to find its edited form. */
const PAIR_WINDOW = 32;

function rowId(kind: "o" | "a" | "d", n: number): RowId {
  const id = `${kind}${n}`;
  if (!isRowId(id)) throw new RangeError(`no row id for ${id}`);
  return id;
}

/** The number after the highest draft id in the rows. */
function idsAfter(ids: Iterable<RowId>): number {
  let next = 0;
  for (const id of ids) if (id.startsWith("d")) next = Math.max(next, Number(id.slice(1)) + 1);
  return next;
}

/** A file no commit changes: every line is base's own. */
export function plainRows(path: RepoPath, lines: readonly Line[]): FileRows {
  return { path, rows: lines.map((text, i) => ({ op: " ", id: rowId("o", i), text })), nextId: 0 };
}

/**
 * The rows of a planned file. commitOf says which commit takes a change line. added holds the ids
 * a stored plan keeps for the added lines, in order; a file from git's diff numbers them afresh.
 */
export function planRows(
  file: TextFile,
  commitOf: (hunk: HunkId, change: number) => number | null,
  added?: readonly RowId[],
): FileRows {
  const base = file.base?.lines ?? [];
  const rows: Row[] = [];
  let old = 0;
  let adds = 0;
  const keepTo = (end: number): void => {
    for (; old < end; old++) rows.push({ op: " ", id: rowId("o", old), text: base[old] ?? "" });
  };
  for (const hunk of file.hunks) {
    keepTo(hunk.oldStart);
    for (const line of hunk.body) {
      if (line.op === " ") keepTo(old + 1);
      else {
        const commit = commitOf(hunk.id, line.change);
        if (line.op === "-") rows.push({ op: "-", id: rowId("o", old++), text: line.text, commit });
        else {
          const id = added?.[adds] ?? rowId("a", adds);
          rows.push({ op: "+", id, text: line.text, commit });
          adds++;
        }
      }
    }
  }
  keepTo(base.length);
  return { path: file.path, rows, nextId: idsAfter(added ?? []) };
}

/** The file's lines once commits 0..k are applied; -1 gives base. */
export function linesAt(rows: readonly Row[], k: number): Line[] {
  return rows.flatMap((row) => {
    if (row.op === " ") return [row.text];
    const applied = (row.commit ?? EVERY_COMMIT) <= k;
    return applied === (row.op === "+") ? [row.text] : [];
  });
}

/** The lines of a that are surely lines of b, as index pairs. */
function surePairs(a: readonly Line[], b: readonly Line[]): [number, number][] {
  const times = (lines: readonly Line[]) => {
    const found = new Map<Line, number>();
    for (const line of lines) found.set(line, (found.get(line) ?? 0) + 1);
    return found;
  };
  const [inA, inB] = [times(a), times(b)];
  const edits = lineDiff(a, b);
  return edits.flatMap((edit, k): [number, number][] => {
    if (edit.op !== "eq") return [];
    const text = a[edit.a] ?? "";
    // Words that occur once name their line. Others only count in place, between lines that stayed.
    const once = inA.get(text) === 1 && inB.get(text) === 1;
    const between = (edits[k - 1]?.op ?? "eq") === "eq" && (edits[k + 1]?.op ?? "eq") === "eq";
    return once || between ? [[edit.a, edit.b]] : [];
  });
}

/**
 * A new plan's rows under the names their lines had in what was shown before, so that whatever
 * points at a line by name still does. A row that is surely no line of it gets a name that was
 * never another's.
 */
export function withIdentity(rows: FileRows, before: FileRows): FileRows {
  const names = new Map<RowId, RowId>();
  const taken = new Set<RowId>();
  const carry = (side: (row: Row) => boolean): void => {
    const was = before.rows.filter(side);
    const now = rows.rows.filter(side);
    const pairs = surePairs(
      was.map((row) => row.text),
      now.map((row) => row.text),
    );
    for (const [i, j] of pairs) {
      const from = was[i]?.id;
      const to = now[j]?.id;
      if (from === undefined || to === undefined || names.has(to) || taken.has(from)) continue;
      names.set(to, from);
      taken.add(from);
    }
  };
  // Base's side first, then the tip's.
  carry((row) => row.op !== "+");
  carry((row) => row.op !== "-");
  const known = new Set(before.rows.map((row) => row.id));
  let next = idsAfter([...known, ...rows.rows.map((row) => row.id)]);
  const named = rows.rows.map((row) => {
    const carried = names.get(row.id);
    if (carried !== undefined) return { ...row, id: carried };
    return known.has(row.id) || taken.has(row.id) ? { ...row, id: rowId("d", next++) } : row;
  });
  return { path: rows.path, rows: named, nextId: idsAfter(named.map((row) => row.id)) };
}

/** How much of the longer line the two share at their ends, 0 to 1, line endings aside. */
function alike(x: string, y: string): number {
  const a = x.replace(/\r?\n$/, "");
  const b = y.replace(/\r?\n$/, "");
  const most = Math.min(a.length, b.length);
  let head = 0;
  while (head < most && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return (head + tail) / Math.max(a.length, b.length, 1);
}

/**
 * Ids for the lines now on disk, carried from the rows shown before. A line that stayed keeps its
 * id, and so does one edited in place: the new text shares half of the old, or a replaced block
 * has equal counts and nothing in it is alike.
 */
function carryIds(shown: readonly Row[], lines: readonly Line[], fresh: () => RowId): RowId[] {
  const ids = new Array<RowId | undefined>(lines.length);
  let gone: Row[] = [];
  let come: number[] = [];
  const flush = (): void => {
    let from = 0;
    let paired = 0;
    for (const row of gone) {
      const end = Math.min(come.length, from + PAIR_WINDOW);
      for (let k = from; k < end; k++) {
        const b = come[k] ?? 0;
        if (alike(row.text, lines[b] ?? "") < 0.5) continue;
        ids[b] = row.id;
        paired++;
        from = k + 1;
        break;
      }
    }
    if (paired === 0 && gone.length === come.length) {
      for (const [k, row] of gone.entries()) ids[come[k] ?? 0] = row.id;
    }
    gone = [];
    come = [];
  };
  const before = shown.map((row) => row.text);
  for (const edit of lineDiff(before, lines)) {
    const row = shown[edit.a];
    if (edit.op === "eq") {
      flush();
      ids[edit.b] = row?.id;
    } else if (edit.op === "del" && row !== undefined) gone.push(row);
    else come.push(edit.b);
  }
  flush();
  return Array.from(ids, (id) => id ?? fresh());
}

/** The commit of the closest changed row from `at`, walking by `step`, or null. */
function nearby(rows: readonly Row[], at: number, step: 1 | -1): number | null {
  for (let k = at, seen = 0; k >= 0 && k < rows.length && seen < NEAR; k += step, seen++) {
    const row = rows[k];
    if (row !== undefined && row.op !== " ") return row.commit;
  }
  return null;
}

/** The latest of the commits, or null when none has one. */
function latest(commits: readonly (number | null)[]): number | null {
  return commits.reduce<number | null>((a, b) => (b === null ? a : Math.max(a ?? b, b)), null);
}

/** One run of lines the disk replaced in the planned tip: rows removed, and new line indexes. */
type Region = { readonly from: number; readonly gone: number[]; readonly come: number[] };

function regions(tip: readonly Line[], lines: readonly Line[], rowOf: readonly number[]) {
  const out: Region[] = [];
  /** Planned-tip lines that stayed, by row index, with the line on disk each became. */
  const stayed = new Map<number, number>();
  let open: Region | null = null;
  let after = 0;
  for (const edit of lineDiff(tip, lines)) {
    if (edit.op === "eq") {
      open = null;
      after = edit.a + 1;
      stayed.set(rowOf[edit.a] ?? 0, edit.b);
      continue;
    }
    if (open === null) {
      open = { from: after, gone: [], come: [] };
      out.push(open);
    }
    if (edit.op === "del") open.gone.push(rowOf[edit.a] ?? 0);
    else open.come.push(edit.b);
  }
  return { replaced: out, stayed };
}

/** A row as it reads: its side, id and text. */
function sighting(row: Row): string {
  return `${row.op}${row.id} ${row.text}`;
}

/**
 * A `-` and a `+` of one commit that now say the same thing cancel. Only inside a run of one
 * commit's changes, where reordering `-` against `+` changes no commit's bytes, and only in a run
 * the draft touched, so git's own hunks are left as they are.
 */
function cancel(rows: readonly Row[], planned: ReadonlySet<string>): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < rows.length; ) {
    const first = rows[i];
    if (first === undefined) break;
    if (first.op === " ") {
      out.push(first);
      i++;
      continue;
    }
    const run: Exclude<Row, { op: " " }>[] = [];
    for (let row = rows[i]; row !== undefined; row = rows[++i]) {
      if (row.op === " " || row.commit !== first.commit) break;
      run.push(row);
    }
    const gone = run.filter((row) => row.op === "-");
    const come = run.filter((row) => row.op === "+");
    const touched = run.some((row) => !planned.has(sighting(row)));
    const edits = touched
      ? lineDiff(
          gone.map((row) => row.text),
          come.map((row) => row.text),
        )
      : [];
    if (!edits.some((edit) => edit.op === "eq")) {
      out.push(...run);
      continue;
    }
    for (const edit of edits) {
      const old = gone[edit.a];
      if (edit.op === "eq" && old !== undefined) out.push({ op: " ", id: old.id, text: old.text });
      else if (edit.op === "del" && old !== undefined) out.push(old);
      else {
        const added = come[edit.b];
        if (added !== undefined) out.push(added);
      }
    }
  }
  return out;
}

/**
 * The rows once the file on disk reads `lines`, from the rows shown before.
 *
 * A line that stays keeps its commit. A changed or removed line a commit added is changed in that
 * commit. Replaced lines keep their commits one for one when the counts match, else they go to the
 * latest commit they replace. A new line, or a change to base code, goes to the commit of the
 * changed line above, else below, else the last commit that touches the file, else none. A file
 * back at its planned tip shows the plan.
 */
export function stepRows(planned: FileRows, previous: FileRows, lines: readonly Line[]): FileRows {
  let nextId = Math.max(previous.nextId, planned.nextId);
  const rowOf = planned.rows.flatMap((row, i) => (row.op === "-" ? [] : [i]));
  const tip = rowOf.map((i) => planned.rows[i]?.text ?? "");
  if (tip.length === lines.length && tip.every((text, i) => text === lines[i])) {
    return { ...planned, nextId };
  }
  // A planned file of any size stands as it is; only an edited one has to be searched.
  if (lines.length > MAX_FILE_LINES) throw new RangeError(`${planned.path} has too many lines`);
  const fresh = (): RowId => rowId("d", nextId++);
  const shown = previous.rows.filter((row) => row.op !== "-");
  const ids = carryIds(shown, lines, fresh);
  // What the view before placed each change in, so a later save does not move it.
  const held = new Map<string, { readonly text: Line; readonly commit: number | null }>();
  for (const row of previous.rows) if (row.op !== " ") held.set(`${row.op}${row.id}`, row);
  /** The commit a line had before, if it is that line still: the same text, or a draft's own. */
  const placed = (key: string, text: Line, commit: number | null): number | null => {
    const before = held.get(key);
    const same = before !== undefined && (before.text === text || key.startsWith("+d"));
    return same ? before.commit : commit;
  };

  const weave = planned.rows;
  const last = latest(weave.map((row) => (row.op === " " ? null : row.commit)));
  const dropped = new Set<number>();
  const removed = new Map<number, Row>();
  const inserted = new Map<number, Row[]>();
  const { replaced, stayed } = regions(tip, lines, rowOf);
  for (const { from, gone, come } of replaced) {
    const start = gone[0] ?? rowOf[from] ?? weave.length;
    const end = gone.length === 0 ? start : (gone[gone.length - 1] ?? start) + 1;
    const taken = gone.flatMap((i) => {
      const row = weave[i];
      return row?.op === "+" ? [row.commit] : [];
    });
    const owner =
      taken.length > 0
        ? latest(taken)
        : (nearby(weave, start - 1, -1) ?? nearby(weave, end, 1) ?? last);
    const ownerAt = (k: number): number | null => {
      const row = weave[gone[k] ?? -1];
      return gone.length === come.length && row?.op === "+" ? row.commit : owner;
    };
    for (const [k, i] of gone.entries()) {
      const row = weave[i];
      if (row === undefined) continue;
      // A line a commit added leaves that commit; a base line becomes a removal.
      if (row.op === "+") dropped.add(i);
      else removed.set(i, { ...row, op: "-", commit: placed(`-${row.id}`, row.text, ownerAt(k)) });
    }
    if (come.length === 0) continue;
    inserted.set(
      end,
      come.map((b, k) => {
        const id = ids[b] ?? fresh();
        const text = lines[b] ?? "";
        return { op: "+", id, text, commit: placed(`+${id}`, text, ownerAt(k)) };
      }),
    );
  }

  const rows: Row[] = [];
  for (let i = 0; i <= weave.length; i++) {
    for (const row of inserted.get(i) ?? []) rows.push(row);
    const row = weave[i];
    if (row === undefined || dropped.has(i)) continue;
    const gone = removed.get(i);
    const now = stayed.get(i);
    if (gone !== undefined) rows.push(gone);
    else if (row.op === "+" && now !== undefined) {
      const id = ids[now] ?? row.id;
      rows.push({ ...row, id, commit: placed(`+${id}`, row.text, row.commit) });
    } else rows.push(row);
  }

  const known = new Set(planned.rows.map(sighting));
  const used = new Set<RowId>();
  const own = cancel(rows, known).map((row) => {
    if (row.op !== "+") return row;
    // A base id belongs to the base line alone, and lines on disk never share one.
    const id = row.id.startsWith("o") || used.has(row.id) ? fresh() : row.id;
    used.add(id);
    return { ...row, id };
  });
  // Read once the rows are made, since making them may have taken ids.
  return { path: planned.path, nextId, rows: own };
}

/** Why a working tree file is shown by name only, or null when its lines can be placed. */
export function unreadable(bytes: string): "too-big" | "too-long" | "binary" | null {
  if (bytes.length > MAX_FILE_BYTES) return "too-big";
  if (bytes.includes("\0")) return "binary";
  let lines = 0;
  for (let at = bytes.indexOf("\n"); at !== -1; at = bytes.indexOf("\n", at + 1)) {
    if (++lines > MAX_FILE_LINES) return "too-long";
  }
  return null;
}

/**
 * A checked out file as git would store it, when the repository converts line endings: CRLF
 * becomes LF, unless the stored file already holds CR, which git leaves alone.
 */
export function storedText(disk: string, stored: string, converts: boolean): string {
  return converts && !stored.includes("\r") ? disk.replaceAll("\r\n", "\n") : disk;
}

/** Context lines around a change, as git's -U3 gives, so a hunk reads and hashes the same. */
const CONTEXT = 3;

/** The rows as hunks a plan can store: each change with its context, near ones joined. */
export function rowHunks(rows: readonly Row[]): StoredHunk[] {
  const spans: [number, number][] = [];
  for (const [i, row] of rows.entries()) {
    if (row.op === " ") continue;
    const last = spans.at(-1);
    if (last !== undefined && i - last[1] <= 2 * CONTEXT + 1) last[1] = i;
    else spans.push([i, i]);
  }
  const hunks: StoredHunk[] = [];
  let at = 0;
  let oldStart = 0;
  for (const [first, last] of spans) {
    const from = Math.max(0, first - CONTEXT);
    for (; at < from; at++) if (rows[at]?.op !== "+") oldStart++;
    const body = rows.slice(from, last + CONTEXT + 1);
    hunks.push({
      oldStart,
      lines: body.map((row) => `${row.op}${row.text}`),
      ids: body.flatMap((row) => (row.op === "+" ? [row.id] : [])),
    });
  }
  return hunks;
}
