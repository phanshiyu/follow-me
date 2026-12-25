/**
 * Tries to break the finish on real repositories. Whatever happens around it, nothing the reader
 * has not seen is committed, and the tree, index and branch end up finished or as they were.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { type TestContext, test } from "node:test";
import { isRepoPath, isSha } from "../src/diff.ts";
import { moveBranch } from "../src/git.ts";
import {
  base,
  drafted,
  ended,
  finish,
  finishStatus,
  fixedA,
  fixedB,
  head,
  hook,
  index,
  open,
  post,
  press,
  reached,
  reason,
  show,
  split,
  tip,
  written,
} from "./draft-finishing.ts";
import { type Review, review } from "./draft-review.ts";
import type { TempRepo } from "./temp-repo.ts";

const paths = (...names: string[]) => names.filter(isRepoPath);

/** What a refused finish must leave exactly as it was. */
const standing = (r: Review) => [head(r), head(r, "feat-split"), index(r)];

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Folders and locks a finish may leave behind in the git folder. */
const litter = (r: Review): string[] =>
  readdirSync(join(r.repo.dir, ".git")).filter(
    (name) => name === "index.lock" || name.startsWith("follow-me-finish-"),
  );

test("a save just after the press is not committed", async (t) => {
  const { r } = await open(t);
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  const before = standing(r);
  await press(r, draft);
  await reached(r, /Checking the draft/);
  r.repo.write("a.ts", `${fixedA}export const unseen = 1;\n`);
  assert.match(reason(await ended(r)), /saved while/);
  assert.deepEqual(standing(r), before);
});

test("a file taken by name and saved after the press is not committed", async (t) => {
  // The page holds a path as git's bytes; the refusal says it as text.
  const name = "lógo.bin";
  const held = Buffer.from(name).toString("latin1");
  const r = await review(t, base, tip, {
    beforeBase: (repo) => repo.write(name, "a\u0000b"),
  });
  await r.follow();
  r.repo.write(name, "a\u0000c");
  const draft = await drafted(r, [held]);
  const before = standing(r);
  await press(r, draft, { include: paths(held), loose: { into: 0 } });
  await reached(r, /Checking the draft/);
  r.repo.write(name, "a\u0000unseen");
  assert.match(reason(await ended(r)), /lógo\.bin was saved while/);
  assert.deepEqual(standing(r), before);
});

/** A pre-commit hook slow enough for something to happen while it runs. */
const slow = (r: Review) => hook(r, "pre-commit", "sleep 2");

/** Presses Commit and waits until the hook is running. */
async function duringHook(t: TestContext, happens: (r: Review) => void) {
  const { r } = await open(t);
  r.repo.git("branch", "side");
  slow(r);
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  const before = [...standing(r), head(r, "side")];
  await press(r, draft);
  await reached(r, /Committing/);
  await later(700);
  happens(r);
  const status = await ended(r);
  return { r, before, after: [...standing(r), head(r, "side")], said: reason(status) };
}

test("switching branches while a hook runs puts nothing on either branch", async (t) => {
  const { before, after, said } = await duringHook(t, (r) =>
    r.repo.git("checkout", "--quiet", "side"),
  );
  assert.match(said, /another branch is checked out/);
  assert.deepEqual(after, before);
});

test("a merge started while a hook runs stops the finish", async (t) => {
  const { r, before, after, said } = await duringHook(t, (r) => {
    const tree = r.repo.git("rev-parse", "main^{tree}").trim();
    const theirs = r.repo.git("commit-tree", tree, "-p", "main", "-m", "theirs").trim();
    r.repo.git("merge", "--quiet", "--no-ff", "--no-commit", theirs);
  });
  assert.match(said, /merge, rebase or cherry-pick/);
  assert.deepEqual(after, before);
  assert.ok(existsSync(join(r.repo.dir, ".git", "MERGE_HEAD")), "the merge was disturbed");
});

test("an amend while a hook runs stops the finish", async (t) => {
  const { r, said } = await duringHook(t, (r) =>
    r.repo.git("commit", "--quiet", "--amend", "--no-verify", "--message", "reworded"),
  );
  assert.match(said, /the branch moved/);
  assert.equal(r.repo.git("log", "-1", "--format=%s"), "reworded\n");
});

test("a second press, a swap and an end all wait for the finish under way", async (t) => {
  const { r } = await open(t);
  slow(r);
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  await press(r, draft);
  await reached(r, /Committing/);
  const again = await post(r, "api/finish", {
    content: draft.content,
    include: [],
    leaveOut: [],
    loose: null,
  });
  assert.equal(again.status, 409);
  assert.match(await again.text(), /already being committed/);
  for (const [path, body] of [
    ["api/version", { version: 2, hash: "0" }],
    ["api/end", {}],
  ] as const) {
    const asked = await post(r, path, body);
    assert.equal(asked.status, 409, path);
    assert.match(await asked.text(), /being committed/);
  }
  assert.equal((await ended(r)).state, "done");
});

test("a branch that will not move leaves a partly staged file as it was", async (t) => {
  const { r } = await open(t);
  r.repo.write("a.ts", `${fixedA}// staged only\n`);
  r.repo.git("add", "a.ts");
  r.repo.write("a.ts", fixedA);
  const refuse = 'grep -q " refs/heads/feat$" && [ "$1" = prepared ] && exit 1; exit 0';
  const draft = await drafted(r, ["a.ts"]);
  const before = standing(r);
  hook(r, "reference-transaction", refuse);
  assert.equal((await finish(r, draft)).state, "failed");
  assert.deepEqual(standing(r), before);
  assert.deepEqual(litter(r), []);
});

test("a ref moved under a finish is not moved over", async (t) => {
  const { r } = await open(t);
  const stale = r.repo.git("rev-parse", "feat~1").trim();
  const to = r.repo.git("rev-parse", "feat").trim();
  r.repo.write("a.ts", fixedA);
  r.repo.git("add", "a.ts");
  const before = standing(r);
  assert.ok(isSha(stale) && isSha(to));
  await assert.rejects(
    moveBranch(r.repo.dir, { branch: "feat", from: stale, to }, paths("a.ts")),
    /the branch moved/,
  );
  assert.deepEqual(standing(r), before);
  assert.deepEqual(litter(r), []);
});

const tracked = (repo: TempRepo) => repo.write("config.txt", "mode: local\n");

async function untracking(t: TestContext) {
  const r = await review(t, base, tip, { beforeBase: tracked });
  await r.follow();
  r.repo.git("rm", "--quiet", "--cached", "config.txt");
  return r;
}

const gone = (r: Review) => {
  assert.equal(show(r, "feat:config.txt"), null);
  assert.equal(show(r, "feat-split:config.txt"), null);
  assert.ok(existsSync(join(r.repo.dir, "config.txt")), "the file left the disk");
  assert.equal(r.repo.git("status", "--porcelain"), "?? config.txt\n");
};

test("a file removed from git and kept on disk is committed as a removal", async (t) => {
  const r = await untracking(t);
  const draft = await drafted(r, ["config.txt"]);
  assert.deepEqual(
    draft.names.map((n) => `${n.path} ${n.why}`),
    ["config.txt removed"],
  );
  assert.deepEqual(
    draft.files.map((f) => f.path),
    ["config.txt"],
  );
  const done = await finish(r, draft, { loose: { message: "Stop tracking config" } });
  assert.equal(done.state, "done", reason(done));
  gone(r);
});

test("a removal the agent committed is not put back", async (t) => {
  const r = await untracking(t);
  r.repo.git("commit", "--quiet", "--message", "stop tracking config");
  const habit = head(r);
  const draft = await drafted(r, ["config.txt"]);
  const done = await finish(r, draft, { loose: { message: "Stop tracking config" } });
  assert.equal(done.state, "done", reason(done));
  assert.equal(head(r), habit);
  gone(r);
});

test("a split checked out in another worktree is found before anything is committed", async (t) => {
  const { r } = await open(t);
  const elsewhere = mkdtempSync(join(tmpdir(), "follow-me-elsewhere-"));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  r.repo.git("worktree", "add", "--quiet", "--force", join(elsewhere, "wt"), "feat-split");
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  const before = standing(r);
  assert.match(reason(await finish(r, draft)), /feat-split is checked out/);
  assert.deepEqual(standing(r), before);
});

test("a split that fails after the commit can be written by itself", async (t) => {
  const { r } = await open(t);
  const refuse = 'grep -q " refs/heads/feat-split$" && [ "$1" = prepared ] && exit 1; exit 0';
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  const was = head(r);
  hook(r, "reference-transaction", refuse);
  const failed = await finish(r, draft);
  assert.match(reason(failed), /feat has the new commit.*feat-split was not written/);
  assert.equal(failed.state === "failed" && failed.split, true);
  assert.equal(head(r, "feat~1"), was);
  const made = head(r);

  rmSync(join(r.repo.dir, ".git", "hooks", "reference-transaction"));
  const asked = await post(r, "api/split", {});
  assert.equal(asked.status, 202, await asked.text());
  const done = await ended(r);
  assert.equal(done.state, "done", reason(done));
  assert.equal(head(r), made);
  assert.equal(split(r), fixedA);
  assert.equal(head(r, "feat-split^{tree}"), head(r, "feat^{tree}"));
});

test("a colleague's commit is never written under their name as the reader's split", async (t) => {
  const { r } = await open(t);
  r.repo.write("a.ts", fixedA);
  await drafted(r, ["a.ts"]);
  const theirs = ["-c", "user.name=Robin", "-c", "user.email=robin@example.com"];
  r.repo.git(...theirs, "commit", "--quiet", "--all", "--message", "theirs");
  const before = standing(r);
  assert.match(reason(await finish(r, await drafted(r, ["a.ts"]))), /robin@example\.com/);
  assert.deepEqual(standing(r), before);
});

test("a committed change the page cannot show stops the finish", async (t) => {
  const { r } = await open(t);
  r.repo.write("b.ts", fixedB);
  r.repo.git("commit", "--quiet", "--all", "--message", "out of habit");
  r.repo.git("update-index", "--skip-worktree", "b.ts");
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  const before = standing(r);
  assert.match(reason(await finish(r, draft)), /does not show the changes to b\.ts/);
  assert.deepEqual(standing(r), before);
});

test("a submodule bump is named, and goes in only when the reader says so", async (t) => {
  const library = mkdtempSync(join(tmpdir(), "follow-me-library-"));
  t.after(() => rmSync(library, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=lib", "-c", "user.email=temp@example.com", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  git(library, "init", "--quiet");
  git(library, "commit", "--quiet", "--allow-empty", "--message", "one");
  const r = await review(t, base, tip, {
    beforeBase: (repo) => {
      repo.git("-c", "protocol.file.allow=always", "submodule", "add", "--quiet", library, "lib");
    },
  });
  await r.follow();
  const inside = join(r.repo.dir, "lib");
  git(inside, "commit", "--quiet", "--allow-empty", "--message", "two");
  const bumped = git(inside, "rev-parse", "HEAD");
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts", "lib"]);
  assert.deepEqual(
    draft.names.map((n) => `${n.path} ${n.why}`),
    ["lib submodule"],
  );
  assert.match(reason(await finish(r, draft)), /say whether.*lib \(submodule\)/);
  const done = await finish(r, draft, { include: paths("lib"), loose: { into: 0 } });
  assert.equal(done.state, "done", reason(done));
  assert.equal(r.repo.git("rev-parse", "feat:lib").trim(), bumped);
  assert.equal(r.repo.git("rev-parse", "feat-split:lib").trim(), bumped);
});

test("a filtered file edited before the page opened is named", async (t) => {
  const r = await review(t, base, tip, {
    beforeBase: (repo) => {
      repo.git("config", "filter.same.clean", "cat");
      repo.write(".gitattributes", "*.dat filter=same\n");
      repo.write("rows.dat", "one\n");
    },
  });
  r.repo.write("rows.dat", "one\ntwo\n");
  await r.follow();
  const draft = await drafted(r, ["rows.dat"]);
  assert.deepEqual(
    draft.names.map((n) => `${n.path} ${n.why}`),
    ["rows.dat filtered"],
  );
});

const modeOf = (r: Review, path: string) => r.repo.git("ls-tree", "feat", path).slice(0, 6);

for (const [say, mode] of [
  ["leaveOut", "100644"],
  ["include", "100755"],
] as const) {
  test(`a mode change beside drafted lines, ${say}: the lines go in either way`, async (t) => {
    const { r } = await open(t);
    r.repo.write("a.ts", fixedA);
    chmodSync(join(r.repo.dir, "a.ts"), 0o755);
    const draft = await drafted(r, ["a.ts"]);
    assert.deepEqual(
      draft.names.map((n) => `${n.path} ${n.why}`),
      ["a.ts mode"],
    );
    const done = await finish(r, draft, { [say]: paths("a.ts") });
    assert.equal(done.state, "done", reason(done));
    assert.equal(show(r, "feat:a.ts"), fixedA);
    assert.equal(modeOf(r, "a.ts"), mode);
  });
}

test("a git too old to run hooks is said so, not blamed on a hook", async (t) => {
  const bin = mkdtempSync(join(tmpdir(), "follow-me-old-git-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const script = `#!/bin/sh\n[ "$1" = version ] && echo "git version 2.30.1" && exit 0\nexec "${real}" "$@"\n`;
  writeFileSync(join(bin, "git"), script, { mode: 0o755 });
  const PATH = `${bin}${delimiter}${process.env["PATH"]}`;
  const { r } = await open(t, { env: { PATH } });
  r.repo.write("a.ts", fixedA);
  const before = standing(r);
  assert.match(reason(await finish(r, await drafted(r, ["a.ts"]))), /needs git 2\.36.*2\.30\.1/);
  assert.deepEqual(standing(r), before);
});

const amending = (change: string) =>
  `[ -f .git/amended ] && exit 0\ntouch .git/amended\n${change}\ngit commit --quiet --amend --no-verify`;

test("a post-commit hook that changes the commit has it taken back", async (t) => {
  const { r } = await open(t);
  hook(r, "post-commit", `${amending("echo unseen >> a.ts; git add a.ts")} --no-edit`);
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  const before = standing(r);
  assert.match(reason(await finish(r, draft)), /post-commit hook changed/);
  assert.deepEqual(standing(r), before);
  assert.deepEqual(litter(r), []);
});

test("a post-commit hook that only rewords the commit is kept", async (t) => {
  const { r } = await open(t);
  hook(r, "post-commit", `${amending("true")} --message "Apply review fixes (ref 12)"`);
  r.repo.write("a.ts", fixedA);
  const done = await finish(r, await drafted(r, ["a.ts"]));
  assert.equal(done.state, "done", reason(done));
  assert.equal(r.repo.git("log", "-1", "--format=%s"), "Apply review fixes (ref 12)\n");
  assert.equal(done.state === "done" && done.commit, head(r));
  assert.equal(split(r), fixedA);
});

/**
 * Kills the server from inside a hook, whose parent is the git that the server started. The hook
 * goes first, so that it strikes once.
 */
const KILL = 'rm -f "$0"; kill -9 $(ps -o ppid= -p $PPID)';

/** Waits until the server has died of the hook. */
async function killed(pid: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    assert.ok(Date.now() < deadline, "the hook never killed the server");
    await later(20);
  }
}

/** After the server died: the agent runs follow-me, which starts another. */
async function revived(r: Review) {
  // The git that ran the hook finishes on its own.
  await later(1000);
  const ran = r.run("--no-open", "--wait", "0");
  assert.equal(ran.code, 0, ran.out);
  return r.follow();
}

test("a server killed while a hook runs leaves everything as it was", async (t) => {
  const { r } = await open(t);
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  const before = standing(r);
  const { pid } = r.server();
  hook(r, "pre-commit", KILL);
  await press(r, draft);
  await killed(pid);
  await revived(r);
  assert.deepEqual(standing(r), before);
  assert.deepEqual(litter(r), []);
});

test("what a killed finish left is cleared from whichever branch follow-me is next run", async (t) => {
  const { r } = await open(t);
  r.repo.git("branch", "side");
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  const { pid } = r.server();
  hook(r, "pre-commit", KILL);
  await press(r, draft);
  await killed(pid);
  await later(1000);
  r.repo.git("checkout", "--quiet", "side");
  r.run("--no-open", "--wait", "0");
  assert.deepEqual(litter(r), []);
});

test("a server killed as the branch moves is finished by the next follow-me", async (t) => {
  const { r } = await open(t);
  const then = `grep -q " refs/heads/feat$" && [ "$1" = committed ] && ${KILL}; true`;
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts"]);
  const was = head(r);
  const { pid } = r.server();
  hook(r, "reference-transaction", then);
  await press(r, draft);
  await killed(pid);
  await later(500);
  assert.equal(head(r, "feat~1"), was, "the branch did not move before the kill");
  await revived(r);
  assert.equal(r.repo.git("status", "--porcelain"), "");
  assert.deepEqual(litter(r), []);
  // The split is what the kill left undone, and pressing again writes it.
  const done = await finish(r, await drafted(r, []));
  assert.equal(done.state, "done", reason(done));
  assert.equal(split(r), fixedA);
});

test("signed repositories get signed commits, on the branch and the split", async (t) => {
  const keys = mkdtempSync(join(tmpdir(), "follow-me-keys-"));
  t.after(() => rmSync(keys, { recursive: true, force: true }));
  const key = join(keys, "key");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
  const { r } = await open(t, {
    beforeBase: (repo) => {
      repo.git("config", "gpg.format", "ssh");
      repo.git("config", "user.signingkey", `${key}.pub`);
      repo.git("config", "commit.gpgsign", "true");
    },
  });
  r.repo.write("a.ts", fixedA);
  const done = await finish(r, await drafted(r, ["a.ts"]));
  assert.equal(done.state, "done", reason(done));
  for (const rev of ["feat", "feat-split", "feat-split~1"]) {
    assert.match(r.repo.git("cat-file", "commit", rev), /^gpgsig -----BEGIN SSH SIGNATURE/m, rev);
  }
  assert.deepEqual(written(r, "a.ts").at(-1), [fixedA]);
});

test("the folder a killed finish left is cleared by the next one", async (t) => {
  const { r } = await open(t);
  mkdirSync(join(r.repo.dir, ".git", "follow-me-finish-999999999-old"));
  r.repo.write("a.ts", fixedA);
  const done = await finish(r, await drafted(r, ["a.ts"]));
  assert.equal(done.state, "done", reason(done));
  assert.deepEqual(litter(r), []);
  assert.equal((await finishStatus(r))?.state, "done");
});
