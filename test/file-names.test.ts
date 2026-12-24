/** `git cat-file --batch` reads one name per line, and a branch chooses its file names. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isRepoPath } from "../src/diff.ts";
import { blobsAt, resolveCommit } from "../src/git.ts";
import type { RepoPath } from "../src/types.ts";
import { commit, put, repo } from "./hostile-repo.ts";

function path(name: string): RepoPath {
  assert.ok(isRepoPath(name));
  return name;
}

/**
 * git reads "x\nHEAD:decoy" as two names, and drops the CR of "b\r" so that it asks for "b".
 * Either way it would answer with another file's content.
 */
for (const name of ["x\nHEAD:decoy", "b\r"]) {
  test(`reading ${JSON.stringify(name)} is refused, not answered with another file`, async (t) => {
    const dir = repo(t);
    put(dir, "decoy", "not the file asked for\n");
    put(dir, "b", "not the file asked for\n");
    put(dir, "x", "not the file asked for\n");
    put(dir, name, "the file asked for\n");
    commit(dir, "names");
    const tip = await resolveCommit(dir, "HEAD");
    await assert.rejects(blobsAt(dir, tip, [path(name), path("app.js")]), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.includes(`${JSON.stringify(name).slice(1, -1)}`), error.message);
      assert.match(error.message, /line break/);
      return true;
    });
  });
}
