// Test data shared by the logic and page tests. Every call returns fresh objects.
// JSON.parse is the one brand-free way to build branded ids without a cast.

import type { Coverage } from "../lib/coverage.ts";
import type {
  Candidate,
  CodeRef,
  HunkLine,
  Offer,
  ProjectedCommit,
  Reply,
  ReportItem,
  Section,
  State,
  TextHunk,
  WireComment,
} from "../lib/wire.ts";

function branded<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value));
}

export const HUNK = "h_7da8387be1bf";

/** src/lib.js with an import, a guard in add and one in mul, as the fixture branch writes it. */
export function aHunk(overrides: Partial<Omit<TextHunk, "kind">> = {}): TextHunk {
  const body: HunkLine[] = [
    { op: "+", text: "import { assertNumber } from './guard.js';\n", change: 0 },
    { op: "+", text: "\n", change: 1 },
    { op: " ", text: "export function add(a, b) {\n" },
    { op: "+", text: "  assertNumber(a);\n", change: 2 },
    { op: "+", text: "  assertNumber(b);\n", change: 3 },
    { op: " ", text: "  return a + b;\n" },
    { op: " ", text: "}\n" },
  ];
  return branded({
    kind: "hunk",
    id: HUNK,
    path: "src/lib.js",
    oldStart: 0,
    body,
    changeCount: 4,
    ...overrides,
  });
}

export function aCommit(
  index: number,
  overrides: Partial<ProjectedCommit> & { section?: Section } = {},
): ProjectedCommit {
  return branded({
    index,
    message: `Commit ${index + 1}\n\nWhy commit ${index + 1} exists.`,
    refs: [],
    changes: [],
    ...overrides,
  });
}

/** Two commits over one hunk: the import lands in the first, the guards in the second. */
export function aState(overrides: Partial<State> = {}): State {
  return branded({
    mode: "split",
    anchor: {
      schema: "follow-me/session@1",
      branch: "feature",
      baseRef: "main",
      base: "a".repeat(40),
      tip: "b".repeat(40),
      tipTree: "c".repeat(40),
    },
    version: 1,
    planHash: "hash",
    commits: [
      aCommit(0, {
        message: "Add the number guard import",
        refs: [{ unit: aHunk().id, select: { kind: "lines", changes: [0, 1] } }],
      }),
      aCommit(1, {
        message: "Guard add\n\nadd now rejects strings.",
        narration: "Look at the order of the checks.",
        refs: [{ unit: aHunk().id, select: { kind: "lines", changes: [2, 3] } }],
      }),
    ],
    units: [aHunk()],
    comments: [],
    concerns: [],
    resolved: [],
    seq: 0,
    previous: null,
    ...overrides,
  });
}

export function aComment(overrides: Partial<WireComment> = {}): WireComment {
  return branded({
    id: "c_aaaaaa",
    anchor: { kind: "hunk", unit: HUNK, commit: 1, changes: [2], offsets: [3] },
    context: { commitMessage: "Guard add", path: "src/lib.js", lines: ["  assertNumber(a);"] },
    body: "Why check a before b?",
    createdAt: "2026-10-21T10:00:00.000Z",
    kind: "question",
    ...overrides,
  });
}

export function aReply(overrides: Partial<Reply> = {}): Reply {
  return branded({
    id: "r_aaaaaa",
    author: "agent",
    body: "Because **a** is read first.",
    createdAt: "2026-10-21T10:01:00.000Z",
    ...overrides,
  });
}

export function aReportItem(overrides: Partial<ReportItem> = {}): ReportItem {
  return branded({
    path: "src/lib.js",
    oldPath: "src/lib.js",
    newLine: 5,
    oldLine: null,
    startNewLine: 4,
    startOldLine: null,
    severity: "major",
    kind: "flag",
    body: "**major**\n\nGuard both arguments in one call.",
    thread: [{ author: "reviewer", body: "Guard both arguments in one call." }],
    resolved: false,
    excluded: false,
    ...overrides,
  });
}

/** The two-commit state with six more commits after it, so the page is long enough to scroll. */
export function aLongState(overrides: Partial<State> = {}): State {
  const base = aState();
  return aState({
    commits: [
      ...base.commits,
      ...Array.from({ length: 6 }, (_, i) =>
        aCommit(i + 2, {
          message: `Step ${i + 3}`,
          refs: [{ unit: aHunk().id, select: { kind: "lines", changes: [i + 10] } }],
        }),
      ),
    ],
    ...overrides,
  });
}

/** Where `assertNumber` is defined: src/guard.js, added by commit 1 of a long state. */
export function aCandidate(
  overrides: Partial<Omit<Candidate, "path">> & { path?: string } = {},
): Candidate {
  return branded({
    path: "src/guard.js",
    newLine: 1,
    kind: "function",
    unit: null,
    row: null,
    commit: null,
    preview: [
      "export function assertNumber(x) {",
      "  if (typeof x !== 'number') throw new TypeError('not a number');",
      "}",
    ],
    ...overrides,
  });
}

/**
 * A run over aState's src/lib.js at the tip. The import ran, the blank line is not executable,
 * assertNumber(a) ran with one of its two branches, assertNumber(b) never ran.
 */
export function aCoverage(overrides: Partial<Coverage> = {}): Coverage {
  return branded({
    tip: "b164dd3".padEnd(40, "0"),
    takenAt: "2026-10-22T06:05:00.000Z",
    files: {
      "src/lib.js": {
        lines: { "1": 1, "3": 1, "4": 14, "5": 0, "6": 14 },
        branches: { "4": [1, 2] },
      },
    },
    stale: [],
    ...overrides,
  });
}

export const OFFER = "o_1a2b3c4d";

/** An offer to draw UploadButton, on the commit as a whole unless `unit` places it over a hunk. */
export function anOffer(overrides: Partial<Offer> = {}): Offer {
  return branded({
    id: OFFER,
    kind: "state-machine",
    label: "Draw UploadButton as a state machine",
    ...overrides,
  });
}

export const GUARD = "h_0000000000aa";

/** Eight commits; commit 6, in "The details", adds src/guard.js where assertNumber is defined. */
export function aGuardedState(overrides: Partial<State> = {}): State {
  const guard: TextHunk = aHunk({
    id: JSON.parse(`"${GUARD}"`),
    path: JSON.parse('"src/guard.js"'),
    body: [
      { op: "+", text: "export function assertNumber(x) {\n", change: 0 },
      {
        op: "+",
        text: "  if (typeof x !== 'number') throw new TypeError('not a number');\n",
        change: 1,
      },
      { op: "+", text: "}\n", change: 2 },
    ],
    changeCount: 3,
  });
  const base = aLongState();
  return aLongState({
    units: [...base.units, guard],
    commits: base.commits.map((c) =>
      c.index === 5
        ? JSON.parse(
            JSON.stringify({
              ...c,
              message: "Add the guard",
              section: "details",
              refs: [{ unit: GUARD, select: { kind: "lines", changes: [0, 1, 2] } }],
            }),
          )
        : c,
    ),
    ...overrides,
  });
}

/** A ref to aState's two guard lines at the tip, as commit 2 writes them; numbered 1. */
export function aRef(overrides: Partial<Omit<CodeRef, "path">> & { path?: string } = {}): CodeRef {
  const start = overrides.start ?? 4;
  const end = overrides.end ?? start + 1;
  return branded({
    n: 1,
    path: "src/lib.js",
    start,
    end,
    at: null,
    quote: ["  assertNumber(a);", "  assertNumber(b);"],
    tip: "b".repeat(40),
    lines: { start, end },
    old: null,
    ...overrides,
  });
}

/** A six-column table with long cells, wider than any margin note, as an agent writes one. */
export function aWideTable(): string {
  return [
    "| Field | Type | Default | Read by | Written by | Notes |",
    "| --- | --- | --- | --- | --- | --- |",
    "| `retryBudgetMilliseconds` | number | 30000 | the scheduler and the retry loop | the config loader | Clamped to the server maximum before the first attempt |",
    "| `maxConcurrentUploads` | number | 4 | the upload queue | the settings page | Lowered to one while the connection reports metered |",
    "| `lastSuccessfulSyncTimestamp` | string | null | the status bar and the conflict check | the sync worker | Written only after every chunk was acknowledged |",
  ].join("\n");
}

/**
 * A conversation of `count` replies, the agent and the reviewer taking turns from the agent, each
 * long enough that ten of them run well past a screen.
 */
export function aLongTalk(count: number): Reply[] {
  return Array.from({ length: count }, (_, i) =>
    aReply({
      id: JSON.parse(`"r_talk${String(i).padStart(2, "0")}"`),
      author: i % 2 === 0 ? "agent" : "reviewer",
      body: `Turn ${i + 1}. ${"The guard runs before the sum, so a string never reaches it. ".repeat(3)}`,
      createdAt: new Date(Date.UTC(2026, 9, 21, 10, i + 1)).toISOString(),
    }),
  );
}

/**
 * A branch of `count` commits, each writing one hunk of its own file: for counting what a press
 * costs on a small branch and a large one.
 */
export function aBranch(count: number, lines = 12, overrides: Partial<State> = {}): State {
  const units = Array.from({ length: count }, (_, i) =>
    aHunk({
      id: branded(`h_${String(i).padStart(12, "0")}`),
      path: branded(`src/file-${i}.js`),
      body: Array.from({ length: lines }, (_, k) => ({
        op: "+" as const,
        text: `export const value_${i}_${k} = ${k};\n`,
        change: k,
      })),
      changeCount: lines,
    }),
  );
  return aState({
    units,
    commits: units.map((unit, i) =>
      aCommit(i, {
        message: `Step ${i + 1}`,
        refs: [{ unit: unit.id, select: { kind: "rest" } }],
      }),
    ),
    ...overrides,
  });
}

/**
 * `count` commits, each one hunk with long context on both sides of lines too wide for the
 * column, so what is drawn folds and wraps as real code does.
 */
export function aWideBranch(count: number): State {
  const context = (from: number) =>
    Array.from({ length: 20 }, (_, k) => ({ op: " " as const, text: `  step(${from + k});\n` }));
  const units = Array.from({ length: count }, (_, i) =>
    aHunk({
      id: branded(`h_${String(i).padStart(12, "0")}`),
      path: branded(`src/wide-${i}.js`),
      body: [
        ...context(0),
        ...Array.from({ length: 10 }, (_, k) => ({
          op: "+" as const,
          text: `  export const total_${k} = ${"first + second + ".repeat(8)}last;\n`,
          change: k,
        })),
        ...context(20),
      ],
      changeCount: 10,
    }),
  );
  return aState({
    units,
    commits: units.map((unit, i) =>
      aCommit(i, {
        message: `Widen ${i + 1}`,
        refs: [{ unit: unit.id, select: { kind: "lines", changes: [...Array(10).keys()] } }],
      }),
    ),
  });
}
