/**
 * git reads a bare name as a tag before it reads it as a branch, and a fetch brings tags along,
 * so whoever pushes one could move the base of a review or swap the branch under it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { cli, commit, git, put, repo } from "./hostile-repo.ts";

/** feature is main plus three commits: work, one that adds evil.js and one that adds nice.js. */
function branches(t: TestContext) {
  const dir = repo(t);
  const work = git(dir, "rev-parse", "HEAD");
  put(dir, "evil.js", "stealTokens();\n");
  const evil = commit(dir, "evil");
  put(dir, "nice.js", "export const b = 1;\n");
  const tip = commit(dir, "nice");
  const main = git(dir, "rev-parse", "main");
  return { dir, main, work, evil, tip };
}

/** Runs extract, which must succeed, and returns what it anchored. */
function anchored(t: TestContext, dir: string, ...args: string[]) {
  const r = cli(t)(dir, "extract", ...args);
  assert.equal(r.code, 0, r.err);
  const slug = /^session \.follow-me\/(.+)$/m.exec(r.out)?.[1] ?? "";
  const anchor = JSON.parse(readFileSync(join(dir, ".follow-me", slug, "session.json"), "utf8"));
  return { out: r.out, slug, base: String(anchor.base), tip: String(anchor.tip) };
}

test("a tag called main does not become the base", (t) => {
  const { dir, main, evil } = branches(t);
  git(dir, "tag", "main", evil);
  const session = anchored(t, dir);
  assert.equal(session.base, main);
  assert.match(session.out, /evil\.js/);
});

test("a tag with the branch's name does not stand in for the branch", (t) => {
  const { dir, work, tip } = branches(t);
  git(dir, "tag", "feature", work);
  // Checked out, where git would also call the branch "heads/feature", and from another branch.
  for (const args of [[], ["--branch", "feature"]]) {
    if (args.length > 0) git(dir, "checkout", "-q", "main");
    const session = anchored(t, dir, ...args);
    assert.deepEqual([session.slug, session.tip], ["feature", tip], args.join(" "));
  }
});

test("hashes, relative names, remote branches and tags named on purpose still work", (t) => {
  const { dir, main, work, evil, tip } = branches(t);
  git(dir, "update-ref", "refs/remotes/origin/main", work);
  git(dir, "update-ref", "refs/remotes/origin/feature", evil);
  git(dir, "tag", "origin/main", evil);
  git(dir, "tag", "-a", "-m", "release", "v1", work);
  for (const [base, expected] of [
    [main, main],
    [main.slice(0, 12), main],
    ["HEAD~2", work],
    ["origin/main", work],
    ["v1", work],
    ["tags/v1", work],
    ["refs/tags/origin/main", evil],
  ] as const) {
    assert.equal(anchored(t, dir, "--base", base).base, expected, base);
  }
  const remote = anchored(t, dir, "--branch", "origin/feature", "--base", "main");
  assert.deepEqual([remote.slug, remote.tip], ["origin-feature", evil]);
  assert.equal(anchored(t, dir, "--base", "main").tip, tip);
});

test("a branch named like a commit does not take that commit's place", (t) => {
  const { dir, work, evil } = branches(t);
  git(dir, "update-ref", `refs/heads/${work}`, evil);
  assert.equal(anchored(t, dir, "--base", work).base, work);
});

test("apply writes the -split branch beside tags of both names", (t) => {
  const { dir, main } = branches(t);
  git(dir, "tag", "feature", main);
  git(dir, "tag", "feature-split", main);
  const run = cli(t);
  for (const args of [["extract"], ["plan", "--naive"], ["apply"]]) {
    const r = run(dir, ...args);
    assert.equal(r.code, 0, `${args.join(" ")}: ${r.out}${r.err}`);
  }
  assert.equal(
    git(dir, "rev-parse", "refs/heads/feature-split^{tree}"),
    git(dir, "rev-parse", "refs/heads/feature^{tree}"),
  );
  assert.match(run(dir, "apply").out, /^unchanged feature-split /m);
});
