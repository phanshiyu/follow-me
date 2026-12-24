/**
 * Random plans edited several times over, checked through the real validator. The seed is fixed,
 * so a failure repeats; raise RUNS by hand to search harder.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isRepoPath, isRowId, isSha, storedHunks, withStoredFiles } from "../src/diff.ts";
import { linesAt, rowHunks, stepRows } from "../src/draft.ts";
import { draftPlan, plannedRows } from "../src/draft-plan.ts";
import { lineDiff } from "../src/linediff.ts";
import { serializePlanFile, type ValidPlan, validatePlan } from "../src/plan.ts";
import type { Diff, FileRows, RepoPath, Row, Sha, TextFile } from "../src/types.ts";

const RUNS = 300;
const EDITS = 6;
const COMMITS = 4;

let seed = 11;
const below = (n: number): number => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const word = (): string =>
  ["}", "{", "", "return x;", "a();", "b();", "if (y) {", "const c = 1;"][below(8)] ?? "";
const fresh = (): string => (below(2) === 0 ? `${word()}\n` : `line ${below(999)};\n`);

/** A few splices: lines dropped, added and repeated. */
function edit(lines: readonly string[]): string[] {
  const out = [...lines];
  for (let n = 1 + below(4); n > 0; n--) {
    out.splice(below(out.length + 1), below(4), ...Array.from({ length: below(4) }, fresh));
  }
  return out;
}

const sha = (c: string): Sha => {
  const s = c.repeat(40);
  assert.ok(isSha(s));
  return s;
};
function repoPath(p: string): RepoPath {
  assert.ok(isRepoPath(p));
  return p;
}
const PATH = repoPath("f.txt");

/** A diff of one file, its hunks cut and numbered the way git's are. */
function diffOf(base: readonly string[], tip: readonly string[], tipSha: Sha): Diff {
  const file: TextFile = {
    path: PATH,
    base: { entry: { mode: "100644", blob: sha("1") }, lines: base },
    tip: { entry: { mode: "100644", blob: sha("2") }, bytes: tip.join("") },
    hunks: [],
  };
  // The ids do not matter here: a diff keeps none.
  const id = "o0";
  assert.ok(isRowId(id));
  const rows = lineDiff(base, tip).map((e): Row => {
    if (e.op === "eq") return { op: " ", id, text: base[e.a] ?? "" };
    const text = e.op === "del" ? (base[e.a] ?? "") : (tip[e.b] ?? "");
    return { op: e.op === "del" ? "-" : "+", id, text, commit: null };
  });
  const hunks = storedHunks({ path: PATH, hunks: rowHunks(rows) }, base);
  assert.ok(typeof hunks !== "string", String(hunks));
  return {
    base: sha("a"),
    tip: tipSha,
    baseTree: sha("c"),
    tipTree: sha("d"),
    units: new Map(hunks.map((h) => [h.id, h])),
    textFiles: new Map([[PATH, { ...file, hunks }]]),
  };
}

/** A plan giving each change line to a random commit, with a concern here and there. */
function randomPlan(diff: Diff): ValidPlan {
  const commits = Array.from({ length: COMMITS }, (_, k) => {
    const units: unknown[] = [];
    return { message: `commit ${k}`, units };
  });
  let concerns = 0;
  for (const unit of diff.units.values()) {
    assert.ok(unit.kind === "hunk");
    const lines = new Map<number, number[]>();
    for (let n = 0; n < unit.changeCount; n++) {
      const k = below(COMMITS);
      lines.set(k, [...(lines.get(k) ?? []), n]);
    }
    for (const [k, mine] of lines) {
      const concern = {
        severity: "minor",
        kind: "risk",
        text: `concern ${concerns++}`,
        lines: [mine[0]],
      };
      commits[k]?.units.push({
        unit: `${unit.id}:${mine.join(",")}`,
        ...(below(3) === 0 ? { concerns: [concern], narration: `about ${unit.id}` } : {}),
      });
    }
  }
  const verdict = validatePlan(
    diff,
    { schema: "follow-me/plan@1", base: diff.base, tip: diff.tip, commits, responses: [] },
    { draft: true },
  );
  assert.ok(verdict.ok, JSON.stringify(verdict.ok ? [] : verdict.issues));
  return verdict.plan;
}

const said = (commits: ValidPlan["commits"]): string[] =>
  commits.flatMap((c) => (c.concerns ?? []).map((k) => k.id)).sort();

/** Every commit's content as the next plan writes it, checked against the rows. */
function written(plan: ValidPlan, diff: Diff, next: Diff, view: FileRows, dropEmpty: boolean) {
  const rows = new Map([[PATH, view]]);
  const made = draftPlan({ plan, diff, next, rows }, { unplaced: "Unplaced", dropEmpty });
  const overlaid = withStoredFiles(next, made.file.files ?? []);
  assert.ok(typeof overlaid !== "string", String(overlaid));
  const verdict = validatePlan(overlaid, serializePlanFile(made.file), {
    frozen: true,
    draft: !dropEmpty,
  });
  assert.ok(verdict.ok, JSON.stringify(verdict.ok ? [] : verdict.issues));
  let content = linesAt(view.rows, -1).join("");
  const kept = [...Array(made.file.commits.length + made.dropped.length).keys()];
  let at = 0;
  for (const k of kept) {
    const wanted = linesAt(view.rows, k < COMMITS ? k : Number.MAX_SAFE_INTEGER).join("");
    const commit = verdict.plan.commits[at];
    const planned = k < COMMITS ? `commit ${k}` : "Unplaced";
    if (commit?.message !== planned) {
      assert.equal(wanted, content, `commit ${k} was dropped though it changes the file`);
      continue;
    }
    const change = commit.changes.find((c) => c.path === PATH);
    if (change?.op === "write") content = change.bytes;
    assert.equal(content, wanted, `commit ${k}`);
    at++;
  }
  return { made, verdict };
}

test("random edits keep every commit's content, ids and concerns", () => {
  const seen = { plans: 0, emptied: 0, dropped: 0, merged: 0, edited: 0, stored: 0 };
  for (let run = 0; run < RUNS; run++) {
    const base = Array.from({ length: 1 + below(30) }, fresh);
    const tip = edit(base);
    if (tip.join("") === base.join("")) continue;
    const diff = diffOf(base, tip, sha("b"));
    const plan = randomPlan(diff);
    const file = diff.textFiles.get(PATH);
    assert.ok(file);
    const planned = plannedRows(plan, diff, file);
    let view = planned;
    let disk = tip;
    for (let e = 0; e < EDITS; e++) {
      let next = edit(disk);
      let probe: number | null = null;
      if (e === 3 && disk.length > 0) {
        const at = below(disk.length);
        if ((disk[at] ?? "").length > 5) {
          probe = at;
          next = [...disk];
          next[at] = (disk[at] ?? "").replace(/\n$/, " // edited\n");
        }
      }
      if (e === EDITS - 1 && run % 2 === 0) next = [...tip];
      const shown = stepRows(planned, view, next);
      assert.equal(linesAt(shown.rows, Number.MAX_SAFE_INTEGER).join(""), next.join(""));
      const ids = shown.rows.map((r) => `${r.op === "-" ? "-" : "+"}${r.id}`);
      assert.equal(new Set(ids).size, ids.length, "two rows share an id");

      const before = view.rows.filter((r) => r.op !== "-");
      const after = shown.rows.filter((r) => r.op !== "-");
      if (next.join("") === tip.join("")) assert.deepEqual(shown.rows, planned.rows);
      else {
        // A line the edit left alone keeps its id and its commit.
        for (const d of lineDiff(disk, next)) {
          const [a, b] = [before[d.a], after[d.b]];
          if (d.op !== "eq" || a?.op !== "+" || b?.op !== "+") continue;
          assert.equal(b.id, a.id);
          assert.equal(b.commit, a.commit);
        }
        const [a, b] = probe === null ? [] : [before[probe], after[probe]];
        if (a?.op === "+" && b?.op === "+") {
          assert.equal(b.id, a.id, "a line edited in place lost its id");
          seen.edited++;
        }
      }

      const tipNow = diffOf(base, next, sha("e"));
      if (next.join("") !== base.join("")) {
        const { made, verdict } = written(plan, diff, tipNow, shown, false);
        assert.deepEqual(
          said(verdict.plan.commits).filter((id) => said(plan.commits).includes(id)),
          said(plan.commits),
          "a concern was lost or renamed",
        );
        seen.plans++;
        seen.stored += made.file.files === undefined ? 0 : 1;
        seen.emptied += made.file.commits.some((c) => c.units.length === 0) ? 1 : 0;
        seen.merged += tipNow.units.size < diff.units.size ? 1 : 0;
      }
      view = shown;
      disk = next;
    }
    if (disk.join("") !== base.join("")) {
      seen.dropped += written(
        plan,
        diff,
        diffOf(base, disk, sha("e")),
        view,
        true,
      ).made.dropped.length;
    }
  }
  // The run must reach the cases it is here for.
  for (const [name, count] of Object.entries(seen)) assert.ok(count > 20, `${name}: ${count}`);
});
