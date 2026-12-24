/** A branch can commit symbolic links. follow-me reads, writes and deletes through none of them. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { openSession } from "../src/session.ts";
import { cli, commit, git, link, put, repo, scratch, snapshot } from "./hostile-repo.ts";

/** The command failed, named the link, and left everything outside as it was. */
function refused(
  r: { code: number | null; out: string; err: string },
  path: string,
): asserts r is { code: 1; out: string; err: string } {
  assert.equal(r.code, 1, r.out);
  assert.ok(r.err.includes(`${path} is a symbolic link`), r.err);
}

/** An anchor that `clean` would treat as a session of a deleted branch. */
function deadSession(dir: string): string {
  const main = git(dir, "rev-parse", "main");
  const tipTree = git(dir, "rev-parse", "main^{tree}");
  return JSON.stringify({
    schema: "follow-me/session@1",
    branch: "gone",
    baseRef: "main",
    base: main,
    tip: main,
    tipTree,
  });
}

for (const [name, at] of [
  [".follow-me itself", ".follow-me"],
  ["a session folder", ".follow-me/feature"],
  [".follow-me in another letter case", ".Follow-Me"],
] as const) {
  test(`a committed link at ${name} is refused and nothing is written through it`, (t) => {
    const dir = repo(t);
    const outside = scratch(t);
    link(dir, at, outside);
    commit(dir, "link");
    const run = cli(t);
    const r = run(dir, "extract");
    // A case-sensitive disk keeps .Follow-Me apart from .follow-me, so nothing goes through it.
    if (at === ".Follow-Me" && !existsSync(join(dir, ".follow-me"))) return;
    refused(r, join(dir, at === ".Follow-Me" ? ".follow-me" : at));
    assert.deepEqual(snapshot(outside), {});
  });
}

test("clean does not follow a link to delete sessions somewhere else", (t) => {
  const dir = repo(t);
  const outside = scratch(t);
  put(outside, "victim/session.json", deadSession(dir));
  put(outside, "victim/precious.txt", "keep me\n");
  link(dir, ".follow-me", outside);
  commit(dir, "link");
  const before = snapshot(outside);
  const run = cli(t);
  for (const args of [["clean"], ["clean", "--all"]]) {
    refused(run(dir, ...args), join(dir, ".follow-me"));
    assert.deepEqual(snapshot(outside), before);
  }
});

test("a linked state file is not read, so its target never reaches the output", (t) => {
  const dir = repo(t);
  const outside = scratch(t);
  put(outside, "secret", "TOPSECRET-token\n");
  link(dir, ".follow-me/feature/draft.json", join(outside, "secret"));
  commit(dir, "link");
  const r = cli(t)(dir, "check");
  refused(r, join(dir, ".follow-me/feature/draft.json"));
  assert.doesNotMatch(r.out + r.err, /TOPSECRET/);
});

test("coverage opens the session before it reads an lcov file, which may be a linked one", (t) => {
  const dir = repo(t);
  const outside = scratch(t);
  put(outside, "secret", "TOPSECRET-token\n");
  link(dir, ".follow-me/feature/lcov/all.info", join(outside, "secret"));
  commit(dir, "link");
  const r = cli(t)(dir, "coverage", ".follow-me/feature/lcov/all.info");
  refused(r, join(dir, ".follow-me/feature/lcov/all.info"));
  assert.doesNotMatch(r.out + r.err, /TOPSECRET/);
});

test("a link planted after the session opened is not written or read through", async (t) => {
  const dir = repo(t);
  const outside = scratch(t);
  const session = await openSession(dir);
  put(outside, "prompt.md", "mine\n");
  symlinkSync(join(outside, "prompt.md"), session.promptPath);
  assert.throws(() => session.writePrompt("theirs"), /prompt\.md is a symbolic link/);
  symlinkSync(outside, join(session.dir, "plans"));
  assert.throws(() => session.plans(), /plans is a symbolic link/);
  assert.deepEqual(snapshot(outside), { "prompt.md": "mine\n" });
});

/** install and uninstall with a skill path of the repo's that leads outside it. */
function linkedSkill(t: TestContext, at: string, target: (outside: string) => string) {
  const dir = repo(t);
  const outside = scratch(t);
  put(outside, "follow-me/SKILL.md", "mine\n");
  link(dir, at, target(outside));
  commit(dir, "link");
  return { dir, outside, run: cli(t), before: snapshot(outside) };
}

for (const [name, at, target] of [
  ["SKILL.md", ".claude/skills/follow-me/SKILL.md", "follow-me/SKILL.md"],
  ["porting.md", ".claude/skills/follow-me/porting.md", "follow-me/SKILL.md"],
  ["the skill folder", ".claude/skills/follow-me", "follow-me"],
  ["the skills folder", ".claude/skills", "."],
  ["the harness folder", ".claude", "."],
] as const) {
  test(`install and uninstall --project refuse a link at ${name}`, (t) => {
    const { dir, outside, run, before } = linkedSkill(t, at, (o) => join(o, target));
    for (const verb of [["install"], ["install", "--dry-run"], ["uninstall"]]) {
      refused(run(dir, ...verb, "--project", "--harness", "claude"), join(dir, at));
      assert.deepEqual(snapshot(outside), before);
    }
  });
}

test("install --project writes nothing when any harness path is a link", (t) => {
  const { dir, run } = linkedSkill(t, ".cursor", (o) => o);
  refused(run(dir, "install", "--project", "--harness", "claude,cursor"), join(dir, ".cursor"));
  assert.equal(existsSync(join(dir, ".claude")), false);
});

/** The commands a user runs in their own repo, all of which must still work. */
function everyday(t: TestContext, dir: string): void {
  const run = cli(t);
  for (const args of [
    ["extract"],
    ["plan", "--naive"],
    ["check"],
    ["apply"],
    ["status"],
    ["clean"],
    ["install", "--project", "--harness", "claude"],
    ["uninstall", "--project", "--harness", "claude"],
  ]) {
    const r = run(dir, ...args);
    assert.equal(r.code, 0, `${args.join(" ")}: ${r.out}${r.err}`);
  }
}

test("a repo reached through a link of the user's own still works", (t) => {
  const dir = repo(t);
  const via = join(scratch(t), "via");
  symlinkSync(dir, via);
  everyday(t, via);
  assert.equal(readFileSync(join(dir, ".follow-me/.gitignore"), "utf8"), "*\n");
});

test("a linked worktree still works", (t) => {
  const dir = repo(t);
  const tree = join(scratch(t), "tree");
  git(dir, "checkout", "-q", "main");
  git(dir, "worktree", "add", "-q", tree, "feature");
  everyday(t, tree);
});

test("links elsewhere in the repo are none of follow-me's business", (t) => {
  const dir = repo(t);
  link(dir, "docs-link", "app.js");
  mkdirSync(join(dir, ".claude"), { recursive: true });
  symlinkSync("../docs-link", join(dir, ".claude/notes"));
  commit(dir, "links");
  everyday(t, dir);
  rmSync(join(dir, "docs-link"));
});
