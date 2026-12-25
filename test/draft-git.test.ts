/**
 * The finish on real repositories: a planned branch is edited and committed, and the plan made from
 * the edit writes commits with the bytes the draft showed.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { isRepoPath, isSha, splitLines } from "../src/diff.ts";
import { MAX_FILE_LINES, plainRows, stepRows, storedText, unreadable } from "../src/draft.ts";
import { type DraftPlan, differsFromPage, draftPlan, plannedRows } from "../src/draft-plan.ts";
import { loadDiff, treeFiles, writeBranch } from "../src/git.ts";
import { serializePlanFile, type ValidPlan, validatePlan } from "../src/plan.ts";
import { diffWithStored } from "../src/session.ts";
import type { Diff, FileRows, RepoPath, UnitId } from "../src/types.ts";
import { makeTempRepo, type TempRepo } from "./temp-repo.ts";

type Files = Readonly<Record<string, string | Uint8Array | null>>;

/** Which unit ids each commit takes, by path: "f" for all of a file's, "f:0" for its first. */
type Takes = Readonly<Record<string, readonly string[]>>;

type Planned = { readonly repo: TempRepo; readonly diff: Diff; readonly plan: ValidPlan };

/** A branch of one commit over base, planned as the commits `takes` names. */
async function planned(t: TestContext, base: Files, tip: Files, takes: Takes): Promise<Planned> {
  const repo = makeTempRepo();
  t.after(() => repo.cleanup());
  repo.commit("base", base);
  repo.git("checkout", "--quiet", "-b", "feat");
  repo.commit("work", tip);
  const diff = await loadDiff(repo.dir, "main", "feat");
  const of = (path: string): UnitId[] =>
    [...diff.units.values()].filter((u) => u.path === path).map((u) => u.id);
  const commits = Object.entries(takes).map(([message, names]) => ({
    message,
    units: names.map((name) => {
      const [path = "", index] = name.split(":");
      if (index === undefined) return of(path);
      return of(path).slice(Number(index), Number(index) + 1);
    }),
  }));
  const verdict = validatePlan(diff, {
    schema: "follow-me/plan@1",
    base: diff.base,
    tip: diff.tip,
    commits: commits.map((c) => ({
      message: c.message,
      units: c.units.flat().map((id) => ({
        unit: id,
        narration: `why ${diff.units.get(id)?.path}`,
      })),
    })),
    responses: [],
  });
  assert.ok(verdict.ok, JSON.stringify(verdict.ok ? [] : verdict.issues));
  return { repo, diff, plan: verdict.plan };
}

type Finished = DraftPlan & {
  readonly plan: ValidPlan;
  /** Where the written commits differ from a page that shows these rows. */
  readonly rows: ReadonlyMap<RepoPath, FileRows>;
  differs(rows?: ReadonlyMap<RepoPath, FileRows>): readonly string[];
  /** Each written commit's message and the content of a path in it, null when absent. */
  content(path: string): readonly (readonly [string, string | null])[];
};

/** Edits the branch, commits, and writes the draft's plan as commits on "split". */
async function finish(from: Planned, edit: Files, into?: number): Promise<Finished> {
  const { repo, diff, plan } = from;
  repo.commit("fix", edit);
  const next = await loadDiff(repo.dir, "main", "feat");
  const rows = new Map<RepoPath, FileRows>();
  for (const [path, content] of Object.entries(edit)) {
    assert.ok(isRepoPath(path));
    const old = diff.textFiles.get(path);
    const now = next.textFiles.get(path);
    if (typeof content !== "string" || unreadable(content) !== null) continue;
    const start =
      old === undefined ? plainRows(path, now?.base?.lines ?? []) : plannedRows(plan, diff, old);
    rows.set(path, stepRows(start, start, splitLines(Buffer.from(content).toString("latin1"))));
  }
  const drafted = { plan, diff, next, rows };
  const loose = into === undefined ? {} : { into };
  const made = draftPlan(drafted, { unplaced: "Unplaced", dropEmpty: true, ...loose });
  const overlaid = await diffWithStored(repo.dir, next, made.file.files ?? []);
  const verdict = validatePlan(overlaid, serializePlanFile(made.file));
  assert.ok(verdict.ok, JSON.stringify(verdict.ok ? [] : verdict.issues));
  const written = await writeBranch(repo.dir, overlaid, verdict.plan, {
    name: "split",
    source: "feat",
    expectedOld: null,
    force: false,
    sign: false,
  });
  assert.equal(repo.git("rev-parse", "split^{tree}"), repo.git("rev-parse", "feat^{tree}"));
  const show = (rev: string): string | null => {
    try {
      return execFileSync("git", ["show", rev], { cwd: repo.dir, stdio: "pipe" }).toString(
        "latin1",
      );
    } catch {
      return null;
    }
  };
  return {
    ...made,
    plan: verdict.plan,
    rows,
    differs: (shown = rows) =>
      differsFromPage({ ...drafted, rows: shown }, made, verdict.plan, into, new Set()).map(
        (d) => `${d.path} in commit ${d.commit + 1}`,
      ),
    content: (path) =>
      written.commits.map((sha, k) => [
        verdict.plan.commits[k]?.message ?? "",
        show(`${sha}:${path}`),
      ]),
  };
}

const lines = (...all: string[]): string => all.map((l) => `${l}\n`).join("");
const numbers = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);

test("lines removed by two commits and put back elsewhere are written as shown", async (t) => {
  const from = await planned(t, { f: "A\nB\nC\nD\n" }, { f: "A\nD\n" }, { "drop B and C": ["f"] });
  // Split the removal across two commits, as the page would have it.
  const [unit] = from.diff.units.keys();
  const split = validatePlan(from.diff, {
    schema: "follow-me/plan@1",
    base: from.diff.base,
    tip: from.diff.tip,
    commits: [
      { message: "drop B", units: [`${unit}:0`] },
      { message: "drop C", units: [`${unit}:1`] },
    ],
    responses: [],
  });
  assert.ok(split.ok);
  const done = await finish({ ...from, plan: split.plan }, { f: "A\nD\nB\nC\n" });
  assert.deepEqual(done.content("f"), [
    ["drop B", "A\nC\nD\n"],
    ["drop C", "A\nD\nB\nC\n"],
  ]);
  assert.equal(done.file.files?.length, 1);
});

test("a commit whose change is taken back is dropped, and its note kept", async (t) => {
  const from = await planned(
    t,
    { f: "a\n", g: "b\n" },
    { f: "a\none\n", g: "b\ntwo\n" },
    { one: ["f"], two: ["g"] },
  );
  const done = await finish(from, { g: "b\n" });
  assert.deepEqual(
    done.dropped.map((c) => [c.message, c.narration]),
    [["two", "why g"]],
  );
  assert.deepEqual(done.content("g"), [["one", "b\n"]]);
  assert.deepEqual(done.content("f"), [["one", "a\none\n"]]);
});

test("two hunks that an edit joins keep their notes and concern ids on the one", async (t) => {
  const base = lines(...numbers(1, 30));
  const tip = base
    .replace("line 5\n", "line 5 changed\n")
    .replace("line 15\n", "line 15 changed\n");
  const repo = await planned(t, { f: base }, { f: tip }, { both: ["f"] });
  const ids = [...repo.diff.units.keys()];
  assert.equal(ids.length, 2);
  const concern = (text: string) => ({ severity: "minor", kind: "risk", text, lines: [0] });
  const verdict = validatePlan(repo.diff, {
    schema: "follow-me/plan@1",
    base: repo.diff.base,
    tip: repo.diff.tip,
    commits: [
      { message: "both", units: ids.map((id, i) => ({ unit: id, concerns: [concern(`c${i}`)] })) },
    ],
    responses: [],
  });
  assert.ok(verdict.ok);
  const joined = tip.replace("line 10\n", "line 10 changed\n");
  const done = await finish({ ...repo, plan: verdict.plan }, { f: joined });
  assert.deepEqual(done.content("f"), [["both", joined]]);
  const before = verdict.plan.commits[0]?.concerns?.map((c) => c.id);
  const after = done.plan.commits[0]?.concerns ?? [];
  assert.deepEqual(
    after.map((c) => c.id),
    before,
  );
  // One hunk now, holding both.
  assert.equal(new Set(after.map((c) => c.unit)).size, 1);
});

test("a new file waits in its own commit, and a deleted one leaves the commit that made it", async (t) => {
  const from = await planned(
    t,
    { keep: "k\n", old: "o1\no2\n" },
    { keep: "k\nmore\n", added: "n1\nn2\n", old: "o1\no2\no3\n" },
    { "extend keep": ["keep", "old"], "add a file": ["added"] },
  );
  const done = await finish(from, { added: null, old: null, fresh: "f\n" });
  assert.deepEqual(done.content("fresh"), [
    ["extend keep", null],
    ["Unplaced", "f\n"],
  ]);
  // "added" never exists now; "old" goes where its last change was.
  assert.deepEqual(done.content("added"), [
    ["extend keep", null],
    ["Unplaced", null],
  ]);
  assert.deepEqual(done.content("old"), [
    ["extend keep", null],
    ["Unplaced", null],
  ]);
  assert.deepEqual(
    done.dropped.map((c) => c.message),
    ["add a file"],
  );
});

test("a rename is a removal where the file was changed and a new file elsewhere", async (t) => {
  const text = lines(...numbers(1, 8));
  const from = await planned(t, { a: text, b: "b\n" }, { a: `${text}more\n` }, { grow: ["a"] });
  const done = await finish(from, { a: null, moved: `${text}more\n` });
  assert.deepEqual(done.content("a"), [
    ["grow", null],
    ["Unplaced", null],
  ]);
  assert.deepEqual(done.content("moved"), [
    ["grow", null],
    ["Unplaced", `${text}more\n`],
  ]);
});

test("a binary file stays in the commit that had it", async (t) => {
  const bytes = (n: number) => new Uint8Array([0, 1, n]);
  const from = await planned(
    t,
    { bin: bytes(1), f: "a\n" },
    { bin: bytes(2), f: "a\nb\n" },
    { image: ["bin"], text: ["f"] },
  );
  const done = await finish(from, { bin: bytes(3), other: bytes(9) });
  assert.deepEqual(done.content("bin"), [
    ["image", "\u0000\u0001\u0003"],
    ["text", "\u0000\u0001\u0003"],
    ["Unplaced", "\u0000\u0001\u0003"],
  ]);
  assert.deepEqual(
    done.content("other").map(([, c]) => c),
    [null, null, "\u0000\u0001\t"],
  );
});

test("a file too long to search keeps the commits of the hunks it had", async (t) => {
  const text = lines(...numbers(1, MAX_FILE_LINES + 10));
  const change = (from: string, n: number) => from.replace(`line ${n}\n`, `line ${n} changed\n`);
  const tip = change(change(text, 10), 5000);
  const from = await planned(
    t,
    { big: text, f: "a\n" },
    { big: tip },
    {
      first: ["big:0"],
      second: ["big:1"],
    },
  );
  const untouched = await finish(from, { f: "a\nb\n" });
  assert.deepEqual(untouched.content("big"), [
    ["first", change(text, 10)],
    ["second", tip],
    ["Unplaced", tip],
  ]);
  from.repo.git("reset", "--quiet", "--hard", "HEAD~1");
  from.repo.git("branch", "--quiet", "--delete", "--force", "split");
  const edited = await finish(from, { big: change(tip, 19000) });
  assert.deepEqual(edited.content("big"), [
    ["first", change(text, 10)],
    ["second", change(tip, 19000)],
  ]);
});

test("CRLF lines are kept as stored", async (t) => {
  const from = await planned(t, { f: "a\r\nb\r\n" }, { f: "a\r\nb2\r\n" }, { edit: ["f"] });
  const done = await finish(from, { f: "a\r\nb3\r\nc\r\n" });
  assert.deepEqual(done.content("f"), [["edit", "a\r\nb3\r\nc\r\n"]]);
});

test("a CRLF checkout of an LF file reads back as git would store it", async (t) => {
  const repo = makeTempRepo();
  t.after(() => repo.cleanup());
  repo.commit("base", { f: "a\nb\n" });
  repo.git("config", "core.autocrlf", "true");
  repo.write("f", "a\r\nb changed\r\n");
  const disk = readFileSync(join(repo.dir, "f"), "latin1");
  const read = storedText(disk, "a\nb\n", true);
  repo.git("commit", "--quiet", "--all", "--message", "edit");
  assert.equal(read, repo.git("show", "HEAD:f"));
});

test("reading a tree asks a partial clone for none of the blobs it lacks", async (t) => {
  const source = makeTempRepo();
  const clone = mkdtempSync(join(tmpdir(), "follow-me-clone-"));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  t.after(() => source.cleanup());
  source.commit("base", { f: "a\n", g: "b\n" });
  source.git("config", "uploadpack.allowFilter", "true");
  const flags = ["--quiet", "--filter=blob:none", "--no-checkout"];
  source.git("clone", ...flags, `file://${source.dir}`, clone);
  const tip = source.git("rev-parse", "HEAD").trim();
  assert.ok(isSha(tip));
  // With the remote gone, anything that would be fetched fails instead.
  source.cleanup();
  assert.deepEqual([...(await treeFiles(clone, tip)).keys()], ["f", "g"]);
});

test("lines in no commit go into the commit the reader picked", async (t) => {
  const from = await planned(
    t,
    { f: "a\n", g: "b\n" },
    { f: "a\none\n", g: "b\ntwo\n" },
    { one: ["f"], two: ["g"] },
  );
  const done = await finish(from, { added: "new\n" }, 0);
  assert.deepEqual(
    done.file.commits.map((c) => c.message),
    ["one", "two"],
  );
  assert.deepEqual(done.content("added"), [
    ["one", "new\n"],
    ["two", "new\n"],
  ]);
  assert.deepEqual(done.differs(), []);
});

test("lines in no commit make one of their own after the plan's", async (t) => {
  const from = await planned(t, { f: "a\n" }, { f: "a\none\n" }, { one: ["f"] });
  const done = await finish(from, { added: "new\n" });
  assert.deepEqual(done.content("added"), [
    ["one", null],
    ["Unplaced", "new\n"],
  ]);
  assert.deepEqual(done.pages, [0, 1]);
  assert.deepEqual(done.differs(), []);
});

test("a commit that would not be written as the page shows it is named", async (t) => {
  const from = await planned(
    t,
    { f: "a\n", g: "b\n" },
    { f: "a\none\n", g: "b\ntwo\n" },
    { one: ["f"], two: ["g"] },
  );
  const done = await finish(from, { g: "b\ntwo\nthree\n" });
  assert.deepEqual(done.differs(), []);
  // The page shows the new line in the first commit; the plan puts it in the second.
  const [path, file] = [...done.rows][0] ?? [];
  assert.ok(path !== undefined && file !== undefined);
  const moved = file.rows.map((row) =>
    row.op === "+" && row.text === "three\n" ? { ...row, commit: 0 } : row,
  );
  assert.deepEqual(done.differs(new Map([[path, { ...file, rows: moved }]])), ["g in commit 1"]);
});
