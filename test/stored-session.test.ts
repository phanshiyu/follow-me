import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { isRepoPath, isRowId, projectFile } from "../src/diff.ts";
import { serializePlanFile, validatePlan } from "../src/plan.ts";
import { diffOfPlan, extractSession, openSession, openSessionAt } from "../src/session.ts";
import type { StoredFile } from "../src/types.ts";
import { makeTempRepo } from "./temp-repo.ts";

const rows = (path: string, ...lines: string[]): StoredFile => {
  let n = 0;
  const ids = lines.flatMap((line) => {
    const id = `d${n}`;
    if (!line.startsWith("+") || !isRowId(id)) return [];
    n++;
    return [id];
  });
  assert.ok(isRepoPath(path));
  return { path, hunks: [{ oldStart: 1, lines, ids }] };
};

test("a plan with its own lines loads again, where git's diff could not express it", async (t) => {
  // Commit 1 deletes B, commit 2 deletes C, and both come back after D. g loses a line and gets it back.
  const repo = makeTempRepo();
  t.after(() => repo.cleanup());
  repo.commit("base", { f: "A\nB\nC\nD\n", g: "1\n2\n3\n" });
  repo.git("checkout", "--quiet", "-b", "feat");
  repo.commit("work", { f: "A\nD\nB\nC\n" });
  const first = await extractSession(repo.dir, { base: "main" });
  const f = rows("f", "-B\n", "-C\n", " D\n", "+B\n", "+C\n");
  const g = rows("g", "-2\n", "+2\n");
  const plan = {
    schema: "follow-me/plan@2",
    base: first.anchor.base,
    tip: first.anchor.tip,
    commits: [],
    responses: [],
  };
  writeFileSync(first.draftPath, JSON.stringify({ ...plan, files: [f, g] }));
  // draft.json names g, which git's diff lacks, so opening the session reads it in.
  const drafting = await openSession(repo.dir);
  const overlaid = validatePlan(drafting.diff, { ...plan, files: [f, g] });
  assert.ok(!overlaid.ok);
  assert.ok(
    overlaid.issues.every((i) => i.kind !== "malformed"),
    JSON.stringify(overlaid.issues),
  );
  const units = overlaid.issues.flatMap((i) => (i.kind === "unassigned" ? [i] : []));
  assert.equal(units.length, 2);
  // -B goes first; -C and both returns go second. g's removal goes first, its return second.
  const at = (path: string) => units.find((u) => u.path === path)?.unit ?? "";
  const commits = [
    { message: "one", units: [`${at("f")}:0`, `${at("g")}:0`] },
    { message: "two", units: [`${at("f")}:1-3`, `${at("g")}:1`] },
  ];
  const verdict = validatePlan(drafting.diff, { ...plan, files: [f, g], commits });
  assert.ok(verdict.ok, JSON.stringify(verdict.ok ? [] : verdict.issues));
  const content = (k: number, path: string) => {
    const change = verdict.plan.commits[k]?.changes.find((c) => c.path === path);
    return change?.op === "write" ? change.bytes : undefined;
  };
  assert.equal(content(0, "f"), "A\nC\nD\n");
  assert.equal(content(1, "f"), "A\nD\nB\nC\n");
  assert.equal(content(0, "g"), "1\n3\n");
  assert.equal(content(1, "g"), "1\n2\n3\n");
  assert.equal(drafting.freeze(verdict.plan), 1);

  for (const session of [await openSession(repo.dir), await openSessionAt(first.dir)]) {
    const stored = session.plans().at(-1);
    assert.ok(stored);
    assert.equal(stored.hash, verdict.plan.hash);
    const again = validatePlan(session.diff, serializePlanFile(stored.file), { frozen: true });
    assert.ok(again.ok, JSON.stringify(again.ok ? [] : again.issues));
    const hunk = session.diff.textFiles.get(f.path);
    assert.ok(hunk);
    assert.equal(
      projectFile(hunk, () => true),
      "A\nD\nB\nC\n",
    );
    assert.deepEqual(
      [...((await diffOfPlan(session, stored))?.units.keys() ?? [])].sort(),
      [at("f"), at("g")].sort(),
    );
  }

  // A planner reordering these commits writes plan@1; what is frozen carries the lines on.
  const session = await openSession(repo.dir);
  const reworded = validatePlan(session.diff, {
    schema: "follow-me/plan@1",
    base: session.anchor.base,
    tip: session.anchor.tip,
    commits: [{ ...commits[0], message: "reworded" }, commits[1]],
  });
  assert.ok(reworded.ok, JSON.stringify(reworded.ok ? [] : reworded.issues));
  assert.equal(reworded.plan.file.schema, "follow-me/plan@2");
  assert.deepEqual(reworded.plan.file.files, verdict.plan.file.files);
});
