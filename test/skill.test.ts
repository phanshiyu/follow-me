import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadDiff } from "../src/git.ts";
import { renderPrompt } from "../src/prompt.ts";
import { makeFixtureRepo } from "./fixture-repo.ts";

const SKILL = readFileSync(new URL("../skills/follow-me/SKILL.md", import.meta.url), "utf8");

test("the skill has the section prompt.md sends the agent to", async (t) => {
  const repo = makeFixtureRepo();
  t.after(repo.cleanup);
  const prompt = renderPrompt({
    mode: "split",
    diff: await loadDiff(repo.dir, "main", "feature"),
    draftPath: "/d/draft.json",
    checkCommand: "follow-me check",
    previousPlan: null,
    review: null,
  });
  const named = /"([^"]+)" in the follow-me skill/.exec(prompt)?.[1];
  assert.ok(named, prompt);
  assert.ok(SKILL.includes(`\n## ${named}\n`), `the skill has no "## ${named}" section`);
});

test("the skill's Stop hook runs follow-me hook, and passes where follow-me is missing or fails", (t) => {
  const front = SKILL.split("---\n")[1] ?? "";
  const command = /^ {2}Stop:\n(?:.*\n)*? {10}command: "(.*)"$/m.exec(front)?.[1];
  assert.ok(command, front);
  const bin = mkdtempSync(join(tmpdir(), "follow-me-hook-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const run = () =>
    spawnSync("/bin/sh", ["-c", command], { cwd: bin, env: { PATH: bin }, encoding: "utf8" });

  const missing = run();
  assert.deepEqual([missing.status, missing.stderr], [0, ""]);
  writeFileSync(join(bin, "follow-me"), '#!/bin/sh\necho "$@"\nexit 2\n', { mode: 0o755 });
  const failing = run();
  assert.deepEqual([failing.status, failing.stdout], [0, "hook\n"]);
});
