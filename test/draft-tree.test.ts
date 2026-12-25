/** Trees that are awkward or private: what the draft shows, names, or must never send. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadDiff } from "../src/git.ts";
import type { DraftState } from "../src/types.ts";
import { type Review, review } from "./draft-review.ts";

const A = "one\ntwo\nthree\n";
const plain = { base: { "a.js": A }, work: { "a.js": "one\nTWO\nthree\n" } };
const SECRET = "hunter2-must-never-be-sent";

/** The draft once it holds `wanted`; fails after a few seconds with what it last held. */
async function draftOf(r: Review, wanted: (draft: DraftState) => boolean): Promise<DraftState> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const { draft } = await r.state();
    if (draft !== null && wanted(draft)) return draft;
    assert.ok(Date.now() < deadline, JSON.stringify(draft));
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const paths = (draft: DraftState) => draft.files.map((f) => f.path);
const names = (draft: DraftState) => draft.names.map((n) => `${n.path} ${n.why}`);
const edited = (draft: DraftState) => paths(draft).some((path) => `${path}` === "a.js");

/** Nothing follow-me sent or wrote holds the words; grep exits 1 when it finds nothing. */
async function neverSent(r: Review, heard: string): Promise<void> {
  assert.ok(!heard.includes(SECRET), "a page was sent the words");
  assert.ok(!(await r.state()).text.includes(SECRET), "api/state holds the words");
  assert.throws(() => execFileSync("grep", ["-rl", SECRET, r.dir, r.home], { stdio: "pipe" }));
}

test("files the plan cannot hold are named, and the others go on updating", async (t) => {
  const r = await review(
    t,
    { "a.js": A, "bin.js": new Uint8Array([0, 1, 2]) },
    {
      "a.js": "one\nTWO\nthree\n",
      "bin.js": "now text\n",
      linked: "now a file\n",
      hollow: "",
      full: "f\n",
    },
    {
      beforeBase: (repo) => symlinkSync("a.js", join(repo.dir, "linked")),
      beforeWork: (repo) => rmSync(join(repo.dir, "linked")),
    },
  );
  const page = await r.follow();
  // A new empty file, an added empty one filled, an added one emptied, and two that were not text.
  r.repo.write("pkg/__init__.py", "");
  r.repo.git("add", "pkg");
  r.repo.write("hollow", "filled\n");
  r.repo.write("full", "");
  r.repo.write("bin.js", "now other text\n");
  r.repo.write("linked", "now another file\n");
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  const draft = await draftOf(r, (d) => edited(d) && d.names.length >= 5);
  assert.equal(draft.state, "live");
  assert.deepEqual(paths(draft), ["a.js"]);
  assert.deepEqual(names(draft), [
    "bin.js not-shown",
    "full not-shown",
    "hollow not-shown",
    "linked not-shown",
    "pkg/__init__.py not-shown",
  ]);
  r.repo.write("a.js", "one\nTWO\nthree\nfive\n");
  await page.next((f) => JSON.stringify(f.files).includes("five"));
});

test("a file the plan refuses is named, and the rest are drafted", async (t) => {
  // A tracked file in a folder named like follow-me's own: no plan may name it.
  const r = await review(t, { ...plain.base, "sub/.follow-me/x": "x\n" }, plain.work);
  await r.follow();
  r.repo.write("sub/.follow-me/x", "y\n");
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  const draft = await draftOf(r, (d) => edited(d) && d.names.length > 0);
  assert.deepEqual([draft.state, names(draft)], ["live", ["sub/.follow-me/x not-shown"]]);
});

test("once the page moves to a new plan, the draft is drawn over that plan", async (t) => {
  const r = await review(t, plain.base, plain.work);
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  await page.next((f) => f.files.length > 0);
  r.repo.git("commit", "--quiet", "--all", "--message", "four");
  r.run("extract", "--base", "main");
  const diff = await loadDiff(r.repo.dir, "main", "feat");
  const plan = {
    schema: "follow-me/plan@1",
    base: diff.base,
    tip: diff.tip,
    commits: [{ message: "both edits", units: [...diff.units.keys()] }],
    responses: [],
  };
  writeFileSync(join(r.dir, "draft.json"), JSON.stringify(plan));
  const swapped = r.run("--no-open", "--wait", "0");
  assert.match(swapped.out, /plan v2/);
  r.repo.write("a.js", "one\nTWO\nthree\nfour\nfive\n");
  const draft = await draftOf(r, (d) => JSON.stringify(d.files).includes("five"));
  assert.deepEqual(
    draft.commits.map((c) => c.message),
    ["both edits"],
  );
});

test("a file taken out of the index is never read, whatever the tip has of it", async (t) => {
  const r = await review(t, plain.base, {
    ...plain.work,
    ".env": "TOKEN=placeholder\n",
    "config.js": "export const token = 'placeholder';\n",
  });
  const page = await r.follow();
  for (const path of [".env", "config.js"]) r.repo.git("rm", "--quiet", "--cached", path);
  r.repo.write(".gitignore", ".env\nconfig.js\n");
  r.repo.write(".env", `TOKEN=${SECRET}\n`);
  r.repo.write("config.js", `export const token = '${SECRET}';\n`);
  const draft = await draftOf(r, (d) => d.names.length >= 3);
  assert.deepEqual(names(draft), [".env removed", ".gitignore untracked", "config.js removed"]);
  // The branch added both files, so removing them leaves their commit nothing of either. The
  // secret-named one is not even drafted.
  assert.deepEqual(
    draft.files.map((f) => [f.path, f.units.length]),
    [["config.js", 0]],
  );
  await neverSent(r, page.heard());
});

test("a secret-named file keeps its words to itself, tracked or in the plan", async (t) => {
  const r = await review(t, plain.base, { ...plain.work, ".env": "TOKEN=placeholder\n" });
  const page = await r.follow();
  r.repo.write(".env", `TOKEN=${SECRET}\n`);
  const draft = await draftOf(r, (d) => d.names.length > 0);
  assert.deepEqual(names(draft), [".env secret"]);
  await neverSent(r, page.heard());
});

test("a file git was told to leave alone is not read", async (t) => {
  const r = await review(t, { ...plain.base, "local.js": "const key = '';\n" }, plain.work);
  r.repo.git("update-index", "--assume-unchanged", "local.js");
  r.repo.write("local.js", `const key = '${SECRET}';\n`);
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  const draft = await draftOf(r, edited);
  assert.deepEqual([paths(draft), names(draft)], [["a.js"], []]);
  await neverSent(r, page.heard());
});

test("a sparse checkout and expanded keywords are not changes", async (t) => {
  const r = await review(
    t,
    { "a.js": A, "kept/k.js": "k\n", "away/x.js": "x\n", "id.js": "// $Id$\n" },
    { "a.js": "one\nTWO\nthree\n" },
    {
      beforeBase: (repo) => repo.write(".gitattributes", "id.js ident\n"),
      beforeWork: (repo) => {
        rmSync(join(repo.dir, "id.js"));
        repo.git("checkout", "--quiet", "--", "id.js");
      },
    },
  );
  r.repo.git("sparse-checkout", "set", "kept");
  assert.ok(!existsSync(join(r.repo.dir, "away/x.js")));
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  const draft = await draftOf(r, edited);
  assert.deepEqual([paths(draft), names(draft)], [["a.js"], []]);
  // An edit beside the keyword is one change, not the expansion too.
  r.repo.write("id.js", "// $Id$\nmore\n");
  const more = await page.next((f) => f.files.some((file) => `${file.path}` === "id.js"));
  assert.ok(!JSON.stringify(more.files).includes("$Id:"));
});

test("a mode change is named, and an unreadable folder pauses only itself", async (t) => {
  // Registered first so it runs first: the folder has to open again before it can be removed.
  let shut = "";
  t.after(() => shut && chmodSync(shut, 0o755));
  const r = await review(t, { ...plain.base, "run.sh": "echo\n", "shut/s.js": "s\n" }, plain.work);
  shut = join(r.repo.dir, "shut");
  await r.follow();
  chmodSync(join(r.repo.dir, "run.sh"), 0o755);
  chmodSync(shut, 0o000);
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  const draft = await draftOf(r, (d) => edited(d) && d.names.some((n) => `${n.path}` === "run.sh"));
  assert.equal(draft.state, "live");
  assert.ok(names(draft).includes("run.sh mode"), `${names(draft)}`);
  assert.ok(names(draft).includes("shut/s.js unreadable"), `${names(draft)}`);
});

test("saves made while git holds the index all arrive once it lets go", async (t) => {
  const r = await review(t, { ...plain.base, "b.js": "b\n" }, plain.work);
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  await draftOf(r, edited);
  const lock = join(r.repo.dir, ".git", "index.lock");
  writeFileSync(lock, "");
  r.repo.write("b.js", "b while locked\n");
  await new Promise((resolve) => setTimeout(resolve, 200));
  r.repo.write("a.js", "one\nTWO\nthree\nwhile locked\n");
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.ok(!page.heard().includes("while locked"), "read while git was writing");
  rmSync(lock);
  const draft = await draftOf(
    r,
    (d) => (JSON.stringify(d.files).match(/while locked/g)?.length ?? 0) >= 2,
  );
  assert.deepEqual(paths(draft), ["a.js", "b.js"]);
});

test("a branch rewritten under the plan pauses the draft at once", async (t) => {
  const r = await review(t, plain.base, plain.work);
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  await page.next((f) => f.files.length > 0);
  // The tree and the index stay as they are; only the ref moves, to before the planned tip.
  r.repo.git("reset", "--quiet", "--soft", "main");
  const paused = await page.next((f) => f.state === "paused");
  assert.equal(paused.reason, "the branch was rewritten under this plan");
});

test("after a pause, a draft that lost files does not keep showing them", async (t) => {
  const r = await review(t, plain.base, plain.work);
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  await page.next((f) => f.files.length > 0);
  const head = join(r.repo.dir, ".git", "HEAD");
  const main = r.repo.git("rev-parse", "main");
  chmodSync(head, 0o000);
  r.repo.write("a.js", "one\nTWO\nthree\nfive\n");
  await page.next((f) => f.state === "paused");
  // The read after the failed one finds a merge in progress before it finds anything else.
  r.repo.write("a.js", plain.work["a.js"]);
  const merge = join(r.repo.dir, ".git", "MERGE_HEAD");
  writeFileSync(merge, main);
  chmodSync(head, 0o644);
  await page.next((f) => f.reason === "a merge, rebase or cherry-pick is in progress");
  rmSync(merge);
  const draft = await draftOf(r, (d) => d.state === "live");
  assert.deepEqual(paths(draft), []);
});
