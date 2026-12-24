import assert from "node:assert/strict";
import { test } from "node:test";
import { isPlanPath, isRepoPath, isRowId, isSha, withStoredFiles } from "../src/diff.ts";
import { MAX_STORED_FILES, parsePlanFile, serializePlanFile } from "../src/plan.ts";
import type { Diff, RepoPath, Sha, StoredFile, TextFile } from "../src/types.ts";

const sha = (c: string): Sha => {
  const s = c.repeat(40);
  assert.ok(isSha(s));
  return s;
};
const path = (p: string): RepoPath => {
  assert.ok(isRepoPath(p));
  return p;
};
const row = (id: string) => {
  assert.ok(isRowId(id));
  return id;
};

const plan = (extra: Record<string, unknown>, commit: Record<string, unknown> = {}) => ({
  schema: "follow-me/plan@2",
  base: sha("a"),
  tip: sha("b"),
  commits: [{ message: "One", units: ["h_0123456789ab"], ...commit }],
  responses: [],
  ...extra,
});
const stored = (path = "f", hunk: Record<string, unknown> = {}) => ({
  files: [{ path, hunks: [{ oldStart: 0, lines: ["-a\n", "+b\n"], ids: ["d0"], ...hunk }] }],
});

function reasons(raw: unknown): string {
  const parsed = parsePlanFile(raw);
  assert.ok(Array.isArray(parsed), "expected the plan to be refused");
  return parsed.map((i) => (i.kind === "malformed" ? `${i.at}: ${i.reason}` : i.kind)).join("\n");
}

test("a derived plan keeps its ids and lines through a round trip", () => {
  const concern = { id: "k_01234567", severity: "minor", kind: "risk", text: "t" };
  const offer = { id: "o_01234567", kind: "diagram", label: "Draw it" };
  const raw = plan(stored(), { id: "g_0badcafe", concerns: [concern], offers: [offer] });
  const parsed = parsePlanFile(raw);
  assert.ok(!Array.isArray(parsed));
  assert.deepEqual(serializePlanFile(parsed), raw);
});

test("a planner's plan stays plan@1, and ids written into one are not kept", () => {
  const concern = { id: "k_01234567", severity: "minor", kind: "risk", text: "t" };
  const commit = { message: "One", units: ["h_0123456789ab"] };
  const written = { ...commit, id: "g_0badcafe", concerns: [concern] };
  const raw = { ...plan({}), schema: "follow-me/plan@1" };
  const parsed = parsePlanFile({ ...raw, commits: [written], ...stored() });
  assert.ok(!Array.isArray(parsed));
  const { id: _concern, ...kept } = concern;
  assert.deepEqual(serializePlanFile(parsed), {
    ...raw,
    commits: [{ ...commit, concerns: [kept] }],
  });
});

test("stored lines from a session file are refused when they are not lines of the repository", () => {
  assert.match(reasons(plan(stored("../outside"))), /inside the repository/);
  assert.match(reasons(plan(stored("a/.GIT/config"))), /inside the repository/);
  assert.match(reasons(plan(stored("f", { lines: ["+one\ntwo\n"] }))), /one line of text/);
  assert.match(reasons(plan(stored("f", { lines: ["b\n"], ids: [] }))), /its op/);
  assert.match(reasons(plan(stored("f", { ids: [] }))), /one id for each/);
  assert.match(reasons(plan(stored("f", { lines: ["+a\n", "+b\n"], ids: ["d0", "d0"] }))), /two/);
  assert.match(reasons(plan(stored("f", { oldStart: -1 }))), /line index/);
  const many = Array.from({ length: MAX_STORED_FILES + 1 }, (_, i) => ({
    path: `${i}`,
    hunks: [],
  }));
  assert.match(reasons(plan({ files: many })), /at most/);
  for (const bad of ["/etc/passwd", "a//b", ".follow-me/x", "a/./b"]) {
    assert.ok(!isPlanPath(bad), bad);
  }
});

/** A diff of one file, f, from base "a b c" to tip "a x c", without git's hunks. */
function oneFile(): Diff {
  const file: TextFile = {
    path: path("f"),
    base: { entry: { mode: "100644", blob: sha("1") }, lines: ["a\n", "b\n", "c\n"] },
    tip: { entry: { mode: "100644", blob: sha("2") }, bytes: "a\nx\nc\n" },
    hunks: [],
  };
  return {
    base: sha("a"),
    tip: sha("b"),
    baseTree: sha("c"),
    tipTree: sha("d"),
    units: new Map(),
    textFiles: new Map([[file.path, file]]),
  };
}

function file(...hunks: [number, string[]][]): StoredFile {
  let n = 0;
  return {
    path: path("f"),
    hunks: hunks.map(([oldStart, lines]) => ({
      oldStart,
      lines,
      ids: lines.filter((l) => l.startsWith("+")).map(() => row(`d${n++}`)),
    })),
  };
}

test("stored hunks stand in a diff only when they match the base and give the tip", () => {
  const good = withStoredFiles(oneFile(), [file([1, ["-b\n", "+x\n"]])]);
  assert.ok(typeof good !== "string", String(good));
  assert.equal(good.units.size, 1);
  const refused = (files: StoredFile[], why: RegExp) => {
    const result = withStoredFiles(oneFile(), files);
    assert.ok(typeof result === "string");
    assert.match(result, why);
  };
  refused([file([1, ["-nope\n", "+x\n"]])], /does not match the base/);
  refused([file([1, ["-b\n", "+y\n"]])], /do not give the branch tip/);
  refused([file([1, ["-b\n", "+x\n"]], [1, ["+x\n"]])], /out of order/);
  refused([file([3, ["-c\n"]])], /past the end/);
  refused([file([0, [" a\n"]])], /changes nothing/);
  refused([{ ...file([1, ["-b\n", "+x\n"]]), path: path("g") }], /not a text file/);
});
