/**
 * Finishing on a real server and repository: the page asks, follow-me commits the working draft on
 * the branch and writes the split, and every split commit holds what the page showed for it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isRepoPath } from "../src/diff.ts";
import {
  base,
  drafted,
  finish,
  fixedA,
  fixedB,
  head,
  hook,
  open,
  post,
  reason,
  show,
  split,
  subjects,
  written,
} from "./draft-finishing.ts";

test("the draft becomes the commits the page shows, and another round adds to them", async (t) => {
  const { r } = await open(t);
  r.repo.write("a.ts", fixedA);
  r.repo.write("b.ts", fixedB);
  r.repo.write("c.ts", "export const c = 3;\n");
  r.repo.git("add", "c.ts");
  const before = head(r);
  const first = await finish(r, await drafted(r, ["a.ts", "b.ts", "c.ts"]), {
    loose: { message: "Add c" },
  });
  assert.equal(first.state, "done", reason(first));

  assert.equal(head(r, "feat~1"), before);
  assert.equal(subjects(r, `${before}..feat`).join(), "Apply review fixes");
  assert.equal(r.repo.git("status", "--porcelain"), "");
  assert.deepEqual(subjects(r, "main..feat-split"), ["commit 1", "commit 2", "Add c"]);
  assert.deepEqual(written(r, "a.ts", "b.ts", "c.ts"), [
    [fixedA, base["b.ts"], null],
    [fixedA, fixedB, null],
    [fixedA, fixedB, "export const c = 3;\n"],
  ]);
  assert.equal(head(r, "feat-split^{tree}"), head(r, "feat^{tree}"));
  const state = JSON.parse((await r.state()).text);
  assert.equal(state.version, 2);
  assert.deepEqual(state.draft?.files ?? [], []);

  // Carry on: only what is new is drafted, and it goes into the same commits.
  const again = `${fixedA}export const more = true;\n`;
  r.repo.write("a.ts", again);
  const draft = await drafted(r, ["a.ts"]);
  assert.deepEqual(
    draft.files.map((f) => f.path),
    ["a.ts"],
  );
  const round = head(r);
  const second = await finish(r, draft);
  assert.equal(second.state, "done", reason(second));
  assert.equal(head(r, "feat~1"), round);
  assert.deepEqual(subjects(r, "main..feat-split"), ["commit 1", "commit 2", "Add c"]);
  assert.equal(split(r), again);
  assert.equal(head(r, "feat-split^{tree}"), head(r, "feat^{tree}"));
});

test("lines in no commit go where the reader says, and are never guessed", async (t) => {
  const { r } = await open(t);
  r.repo.write("c.ts", "export const c = 3;\n");
  r.repo.git("add", "c.ts");
  const draft = await drafted(r, ["c.ts"]);
  const before = head(r);
  assert.match(reason(await finish(r, draft)), /c\.ts.*no commit/);
  assert.equal(head(r), before);
  const done = await finish(r, draft, { loose: { into: 0 } });
  assert.equal(done.state, "done", reason(done));
  assert.deepEqual(subjects(r, "main..feat-split"), ["commit 1", "commit 2"]);
  assert.deepEqual(written(r, "c.ts"), [["export const c = 3;\n"], ["export const c = 3;\n"]]);
});

test("a save after the reader looked stops the finish", async (t) => {
  const { r, page } = await open(t);
  r.repo.write("a.ts", fixedA);
  const seen = await drafted(r, ["a.ts"]);
  r.repo.write("a.ts", `${fixedA}export const late = 1;\n`);
  await page.next((frame) => frame.content > seen.content);
  const before = [head(r), head(r, "feat-split")];
  assert.match(reason(await finish(r, seen)), /changed after you looked/);
  assert.deepEqual([head(r), head(r, "feat-split")], before);
});

test("a commit hook that rewrites the commit stops the finish, and a retry goes through", async (t) => {
  const { r } = await open(t);
  hook(r, "pre-commit", "grep -q hooked a.ts || { echo '// hooked' >> a.ts; git add a.ts; }");
  r.repo.write("a.ts", fixedA);
  const before = [head(r), head(r, "feat-split")];
  const draft = await drafted(r, ["a.ts"]);
  assert.match(reason(await finish(r, draft)), /pre-commit hook changed a\.ts/);
  assert.deepEqual([head(r), head(r, "feat-split")], before);
  // The hook's version is on disk and on the page now, so what is committed is what is shown.
  const deadline = Date.now() + 10_000;
  let next = draft;
  while (next.content === draft.content && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    next = (await r.state()).draft ?? draft;
  }
  const done = await finish(r, next);
  assert.equal(done.state, "done", reason(done));
  assert.equal(split(r), `${fixedA}// hooked\n`);
});

test("a commit hook that fails is said in its own words, with nothing moved", async (t) => {
  const { r } = await open(t);
  hook(r, "commit-msg", "echo 'no ticket number' >&2; exit 1");
  r.repo.write("a.ts", fixedA);
  const before = head(r);
  assert.match(reason(await finish(r, await drafted(r, ["a.ts"]))), /no ticket number/);
  assert.equal(head(r), before);
  assert.equal(r.repo.git("diff", "--cached", "--name-only"), "");
});

test("the index never lags behind a commit that was made", async (t) => {
  const { r } = await open(t);
  // Something takes the index's lock the moment the branch has moved.
  const lock = 'grep -q " refs/heads/feat$" && [ "$1" = committed ] && touch .git/index.lock';
  hook(r, "reference-transaction", `${lock}; true`);
  r.repo.write("a.ts", fixedA);
  const done = await finish(r, await drafted(r, ["a.ts"]));
  assert.equal(done.state, "done", reason(done));
  assert.equal(r.repo.git("diff", "--cached", "--name-only"), "");
});

test("a file git does not know is left out only when the reader says so", async (t) => {
  const { r } = await open(t);
  r.repo.write("a.ts", fixedA);
  r.repo.write("scratch.txt", "notes\n");
  const draft = await drafted(r, ["a.ts", "scratch.txt"]);
  const before = head(r);
  assert.match(reason(await finish(r, draft)), /scratch\.txt/);
  assert.equal(head(r), before);
  const done = await finish(r, draft, { leaveOut: ["scratch.txt"].filter(isRepoPath) });
  assert.equal(done.state, "done", reason(done));
  assert.equal(r.repo.git("status", "--porcelain"), "?? scratch.txt\n");
  assert.equal(show(r, "feat:scratch.txt"), null);
});

test("only files the page names can be asked into a commit", async (t) => {
  const { r } = await open(t);
  r.repo.write(".git/info/exclude", "local.env\n");
  r.repo.write("local.env", "TOKEN=secret\n");
  r.repo.write("data/keep.txt", "notes\n");
  r.repo.write("a.ts", fixedA);
  const draft = await drafted(r, ["a.ts", "data/"]);
  const before = head(r);
  // Ignored, so the page never names it, and no request may bring it in.
  const sneaked = await finish(r, draft, {
    include: ["local.env"].filter(isRepoPath),
    leaveOut: ["data/"].filter(isRepoPath),
  });
  assert.match(reason(sneaked), /local\.env/);
  assert.equal(head(r), before);
  const done = await finish(r, draft, { leaveOut: ["data/"].filter(isRepoPath) });
  assert.equal(done.state, "done", reason(done));
  assert.equal(show(r, "feat:local.env"), null);
});

test("an agent that commits anyway keeps the page, and finishing adds no second commit", async (t) => {
  const { r } = await open(t);
  r.repo.write("a.ts", fixedA);
  await drafted(r, ["a.ts"]);
  r.repo.git("commit", "--quiet", "--all", "--message", "fix out of habit");
  const habit = head(r);
  const ran = r.run("--no-open", "--wait", "0");
  assert.equal(ran.code, 0, ran.out);
  assert.match(ran.out, /do not commit/i);
  assert.doesNotMatch(ran.out, /swapped|re-extracted/);
  assert.equal(JSON.parse((await r.state()).text).version, 1);

  const done = await finish(r, await drafted(r, ["a.ts"]));
  assert.equal(done.state, "done", reason(done));
  assert.equal(head(r), habit);
  assert.equal(split(r), fixedA);
});

test("a split that cannot be written keeps the commit, and a retry writes it", async (t) => {
  const { r } = await open(t);
  r.repo.git("branch", "--force", "feat-split", "main");
  r.repo.write("a.ts", fixedA);
  const before = head(r);
  const draft = await drafted(r, ["a.ts"]);
  // Someone else's branch under the split's name: said before anything is committed.
  assert.match(reason(await finish(r, draft)), /feat-split/);
  assert.equal(head(r), before);
  r.repo.git("branch", "-D", "feat-split");
  const done = await finish(r, draft);
  assert.equal(done.state, "done", reason(done));
  assert.equal(split(r), fixedA);
});

test("someone else's branch is never committed to", async (t) => {
  const { r } = await open(t, { stranger: true });
  r.repo.write("a.ts", fixedA);
  const before = head(r);
  const asked = await post(r, "api/finish", { content: 0, include: [], leaveOut: [], loose: null });
  assert.equal(asked.status, 409, await asked.text());
  assert.equal(head(r), before);
});
