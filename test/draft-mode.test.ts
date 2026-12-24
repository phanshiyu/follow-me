import assert from "node:assert/strict";
import { after, test } from "node:test";
import { loadDiff } from "../src/git.ts";
import { validatePlan } from "../src/plan.ts";
import { makeFixtureRepo } from "./fixture-repo.ts";

const repo = makeFixtureRepo();
after(() => repo.cleanup());

test("a draft view may hold an empty commit and two concerns on one unit", async () => {
  const diff = await loadDiff(repo.dir, repo.base, repo.branch);
  const concern = (text: string) => ({ severity: "minor", kind: "risk", text });
  const units = [...diff.units.keys()].map((unit, i) =>
    i === 0 ? { unit, concerns: [concern("one"), concern("two")] } : unit,
  );
  const plan = {
    schema: "follow-me/plan@1",
    base: diff.base,
    tip: diff.tip,
    commits: [
      { message: "All of it", units },
      { message: "Emptied by an edit", units: [] },
    ],
  };
  const strict = validatePlan(diff, plan);
  assert.ok(!strict.ok);
  assert.deepEqual(strict.issues.map((i) => i.kind).sort(), ["empty-commit", "too-many-concerns"]);
  const view = validatePlan(diff, plan, { draft: true });
  assert.ok(view.ok, JSON.stringify(view.ok ? [] : view.issues));
  assert.deepEqual(
    view.plan.commits.map((c) => [c.changes.length === 0, c.concerns?.length ?? 0]),
    [
      [false, 2],
      [true, 0],
    ],
  );
});
