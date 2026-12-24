/** Reading and watching a working tree full of things that are not plain files. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { isRepoPath } from "../src/diff.ts";
import type { RepoPath } from "../src/types.ts";
import { lookAt, readTreeFile, watchTree } from "../src/worktree.ts";

function path(p: string): RepoPath {
  assert.ok(isRepoPath(p));
  return p;
}

const SECRET = "the secret outside the repository\n";

/** A tree with a file, links to a secret outside it, a pipe and a socket. */
async function tree(t: TestContext): Promise<string> {
  const outside = mkdtempSync(join(tmpdir(), "fm-out-"));
  const root = mkdtempSync(join(tmpdir(), "fm-tree-"));
  writeFileSync(join(outside, "secret"), SECRET);
  writeFileSync(join(root, "plain"), "hello\n");
  symlinkSync(join(outside, "secret"), join(root, "linked"));
  symlinkSync(outside, join(root, "folder"));
  execFileSync("mkfifo", [join(root, "pipe")]);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(join(root, "sock"), resolve));
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  return root;
}

test("only a plain file is read; links, pipes and sockets are named without being followed", async (t) => {
  const root = await tree(t);
  const plain = readTreeFile(root, path("plain"), 100);
  assert.equal(plain.kind === "bytes" ? plain.bytes.toString() : plain.kind, "hello\n");
  assert.deepEqual(readTreeFile(root, path("linked"), 100), { kind: "link" });
  // Through a linked folder, whose target is a plain file.
  assert.deepEqual(readTreeFile(root, path("folder/secret"), 100), { kind: "link" });
  // A read that blocked on the pipe would hang this test.
  assert.deepEqual(readTreeFile(root, path("pipe"), 100), { kind: "special" });
  assert.deepEqual(readTreeFile(root, path("sock"), 100), { kind: "special" });
  assert.deepEqual(readTreeFile(root, path("gone"), 100), { kind: "absent" });
  assert.deepEqual(readTreeFile(root, path("plain/under"), 100), { kind: "absent" });
  assert.deepEqual(readTreeFile(root, path("plain"), 3), { kind: "too-big", size: 6 });
  assert.deepEqual(
    ["plain", "linked", "folder/secret", "pipe", "gone"].map((p) => lookAt(root, path(p)).kind),
    ["file", "link", "link", "special", "absent"],
  );
});

/** Collects what a watch says until `done` accepts it or time runs out. */
async function heard(
  root: string,
  recursive: boolean,
  act: () => void,
  done: (batch: readonly RepoPath[] | null) => boolean,
): Promise<boolean> {
  let finish: (found: boolean) => void = () => {};
  const result = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const sweepMs = recursive ? 60_000 : 100;
  const watch = watchTree(
    root,
    null,
    (batch) => {
      if (done(batch)) finish(true);
    },
    { settleMs: 30, ceilingMs: 200, sweepMs, recursive },
  );
  // fs.watch takes a moment to start following.
  await new Promise((resolve) => setTimeout(resolve, 200));
  act();
  const timer = setTimeout(() => finish(false), 5_000);
  const found = await result;
  clearTimeout(timer);
  watch.close();
  return found;
}

test("a watch names a saved file, says all for git's own state, and skips follow-me's", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "fm-watch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [".git", ".follow-me", "sub/.git", "src"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  const saved: (readonly RepoPath[] | null)[] = [];
  assert.ok(
    await heard(
      root,
      true,
      () => {
        writeFileSync(join(root, ".follow-me", "x"), "x");
        writeFileSync(join(root, "sub/.git", "index"), "x");
        writeFileSync(join(root, ".git", "objects-tmp"), "x");
        writeFileSync(join(root, "src", "a"), "a");
      },
      (batch) => {
        saved.push(batch);
        return batch?.includes(path("src/a")) === true;
      },
    ),
  );
  const named = saved.flatMap<string>((batch) => batch ?? ["all"]);
  assert.ok(
    !named.some((p) => p === "all" || p.startsWith(".follow-me") || p.includes(".git")),
    `${named}`,
  );
  assert.ok(
    await heard(
      root,
      true,
      () => writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/other\n"),
      (batch) => batch === null,
    ),
  );
  // Where fs.watch is not used on the tree, the sweep says so by itself.
  assert.ok(
    await heard(
      root,
      false,
      () => {},
      (batch) => batch === null,
    ),
  );
});
