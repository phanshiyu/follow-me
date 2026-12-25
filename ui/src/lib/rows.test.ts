import { expect, test } from "vitest";
import { aCommit, aHunk, aState } from "../test/factories.ts";
import {
  arrival,
  commitStats,
  describeRows,
  foldContext,
  type Gap,
  hunkTitle,
  lineNumbers,
  opening,
  ownership,
  ownersOf,
  type Row,
  rowsOf,
  scopeOf,
  wholeFile,
} from "./rows.ts";
import type { HunkLine, Unit, UnitId } from "./wire.ts";

test("a commit's own rows are the change, earlier ones context, later additions fold", () => {
  const hunk = aHunk();
  const owners = ownersOf(hunk, ownership(aState().commits));
  expect(rowsOf(hunk.body, owners, 0)).toEqual([
    { kind: "line", line: 0, mine: true },
    { kind: "line", line: 1, mine: true },
    { kind: "line", line: 2, mine: false },
    { kind: "fold", lines: [3, 4], commit: 1, commits: [1] },
    { kind: "line", line: 5, mine: false },
    { kind: "line", line: 6, mine: false },
  ]);
  expect(rowsOf(hunk.body, owners, 1).filter((r) => r.kind === "line" && r.mine)).toEqual([
    { kind: "line", line: 3, mine: true },
    { kind: "line", line: 4, mine: true },
  ]);
});

test("a line a later commit removes is still context, one an earlier commit removed is gone", () => {
  const body = [
    { op: "-" as const, text: "old\n", change: 0 },
    { op: "+" as const, text: "new\n", change: 1 },
  ];
  expect(rowsOf(body, [1, 0], 0)).toEqual([
    { kind: "line", line: 0, mine: false },
    { kind: "line", line: 1, mine: true },
  ]);
  expect(rowsOf(body, [0, 1], 1)).toEqual([{ kind: "line", line: 1, mine: true }]);
});

test("tip numbers shift by what earlier hunks of the same file add or remove", () => {
  const first = aHunk();
  const second = aHunk({
    id: JSON.parse('"h_000000000002"'),
    oldStart: 10,
    body: [
      { op: " ", text: "x\n" },
      { op: "-", text: "y\n", change: 0 },
      { op: "+", text: "z\n", change: 1 },
    ],
    changeCount: 2,
  });
  const units: Unit[] = [second, first];
  const numbers = lineNumbers(units);
  expect(numbers.get(first.id)?.slice(0, 3)).toEqual([
    { old: null, new: 1 },
    { old: null, new: 2 },
    { old: 1, new: 3 },
  ]);
  expect(numbers.get(second.id)).toEqual([
    { old: 11, new: 15 },
    { old: 12, new: null },
    { old: null, new: 16 },
  ]);
});

test("rows are named by tip number, removals by base number, runs collapsed", () => {
  const body = [
    { op: " " as const, text: "a\n" },
    { op: "+" as const, text: "b\n", change: 0 },
    { op: "-" as const, text: "c\n", change: 1 },
  ];
  const numbers = [
    { old: 4, new: 4 },
    { old: null, new: 5 },
    { old: 5, new: null },
  ];
  expect(describeRows(body, numbers, [0])).toBe("line 4");
  expect(describeRows(body, numbers, [1, 0])).toBe("lines 4-5");
  expect(describeRows(body, numbers, [0, 1, 2])).toBe("lines 4-5, old 5");
  expect(describeRows(body, numbers, [2])).toBe("old line 5");
});

test("scopeOf finds the declaration a row sits in", () => {
  expect(scopeOf(aHunk().body, 4)).toBe("add");
  expect(scopeOf(aHunk().body, 0)).toBeNull();
});

test("commitStats counts only the commit's own lines", () => {
  const state = aState();
  const units = new Map<UnitId, Unit>(state.units.map((u) => [u.id, u]));
  const owners = ownership(state.commits);
  expect(commitStats(aCommit(0, state.commits[0]), units, owners)).toEqual({
    added: 2,
    removed: 0,
  });
  expect(commitStats(aCommit(1, state.commits[1]), units, owners)).toEqual({
    added: 2,
    removed: 0,
  });
});

/** Rows 0..n-1 of one commit: its own rows at `mine`, the rest context. */
const lines = (n: number, mine: readonly number[]): Row[] =>
  Array.from({ length: n }, (_, line) => ({ kind: "line", line, mine: mine.includes(line) }));
const shape = (rows: readonly (Row | Gap)[]) =>
  rows.map((r) => (r.kind === "gap" ? `gap:${r.lines.length}:${r.edge}` : `${r.kind}`)).join(" ");

test("foldContext folds long unchanged runs away from the change, keeping three rows around it", () => {
  const rows = lines(30, [15]);
  const folded = foldContext(rows, new Set(), new Set());
  expect(shape(folded)).toBe(["gap:12:top", ...Array(7).fill("line"), "gap:11:bottom"].join(" "));
  const shown = folded.flatMap((r) => (r.kind === "line" ? [r.line] : []));
  expect(shown).toEqual([12, 13, 14, 15, 16, 17, 18]);
});

test("foldContext keeps short runs, kept rows and opened rows", () => {
  expect(shape(foldContext(lines(10, [0, 9]), new Set(), new Set()))).toBe(
    Array(10).fill("line").join(" "),
  );
  const kept = foldContext(lines(40, [0]), new Set([20]), new Set([30]));
  expect(shape(kept)).toBe(
    [
      ...Array(4).fill("line"),
      "gap:13:null",
      ...Array(7).fill("line"),
      "gap:6:null",
      "line",
      "gap:9:bottom",
    ].join(" "),
  );
});

test("an edge gap opens ten rows nearest the change; a middle gap opens whole", () => {
  const top: Gap = { kind: "gap", lines: Array.from({ length: 30 }, (_, i) => i), edge: "top" };
  expect(opening(top)).toEqual(Array.from({ length: 10 }, (_, i) => 20 + i));
  expect(opening({ ...top, edge: "bottom" })).toEqual(Array.from({ length: 10 }, (_, i) => i));
  expect(opening({ ...top, edge: null })).toHaveLength(30);
  expect(opening({ ...top, lines: top.lines.slice(0, 15) })).toHaveLength(15);
});

test("hunkTitle names the tip lines a commit shows, in words", () => {
  const hunk = aHunk();
  const numbers = lineNumbers([hunk]).get(hunk.id) ?? [];
  expect(hunkTitle(hunk.body, numbers, [2, 3, 4, 5], null)).toBe("Lines 3–6");
  expect(hunkTitle(hunk.body, numbers, [3], null)).toBe("Line 4");
  expect(hunkTitle(hunk.body, numbers, [0, 1], "added")).toBe("New file · 2 lines");
  const gone = aHunk({ body: [{ op: "-", text: "x\n", change: 0 }], changeCount: 1 });
  const at = lineNumbers([gone]).get(gone.id) ?? [];
  expect(hunkTitle(gone.body, at, [0], null)).toBe("Old line 1");
  expect(hunkTitle(gone.body, at, [0], "deleted")).toBe("Deleted · 1 line");
});

test("wholeFile is a new or deleted file whose rows are all the commit's own", () => {
  const added = aHunk({ body: [{ op: "+", text: "x\n", change: 0 }], changeCount: 1 });
  expect(wholeFile(added.body, [{ kind: "line", line: 0, mine: true }])).toBe("added");
  expect(wholeFile(added.body, [{ kind: "fold", lines: [0], commit: 2, commits: [2] }])).toBeNull();
  const hunk = aHunk();
  expect(wholeFile(hunk.body, [{ kind: "line", line: 0, mine: true }])).toBeNull();
});

test("lines that later commits bring, one after another, fold into one row naming them", () => {
  const body = [0, 1, 2, 3].flatMap((change): HunkLine[] => [{ op: "+", text: "x\n", change }]);
  const rows = rowsOf(body, [1, 2, 3, 4], 0);
  expect(rows).toEqual([{ kind: "fold", lines: [0, 1, 2, 3], commit: 1, commits: [1, 2, 3, 4] }]);
  const [fold] = rows;
  expect(fold?.kind === "fold" && arrival(fold)).toEqual({
    says: "4 lines arrive in commits",
    which: "2–5",
  });
  // Commits with gaps between them are each still named.
  const apart = rowsOf(body, [1, 2, 4, 6], 0)[0];
  expect(apart?.kind === "fold" && arrival(apart).which).toBe("2–3, 5, 7");
});
