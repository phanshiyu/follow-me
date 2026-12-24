/** The working draft, from a save on disk to the event a page gets, on a real review server. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DraftFrame } from "../src/types.ts";
import { review } from "./draft-review.ts";

const A = "one\ntwo\nthree\n";
const B = "alpha\nbeta\ngamma\n";
const SECRET = "hunter2-must-never-be-sent";

const twoCommits = {
  base: { "a.js": A, "b.js": B },
  work: { "a.js": "one\nTWO\nthree\n", "b.js": "alpha\nBETA\ngamma\n" },
  commits: [["a.js"], ["b.js"]],
} as const;

/** The lines a draft file adds, with the commit each goes to. */
function added(frame: DraftFrame, path: string): (readonly [number, string])[] {
  const file = frame.files.find((f) => f.path === path);
  assert.ok(file, `no ${path} in ${JSON.stringify(frame)}`);
  return file.refs.flatMap(({ commit, ref }) => {
    const unit = file.units.find((u) => u.id === ref.unit);
    const taken = ref.select.kind === "lines" ? ref.select.changes : [];
    return (unit?.body ?? []).flatMap((line) =>
      line.op === "+" && taken.includes(line.change) ? [[commit, line.text] as const] : [],
    );
  });
}

test("a save reaches the page in its commit, and no listener hears of it", async (t) => {
  const r = await review(t, twoCommits.base, twoCommits.work, { commits: twoCommits.commits });
  const page = await r.follow();
  const listener = await r.follow("agent=1");
  r.repo.write("b.js", "alpha\nBETA fixed\ngamma\n");
  const first = await page.next((f) => f.files.length > 0);
  assert.deepEqual(added(first, "b.js"), [[1, "BETA fixed\n"]]);
  assert.equal(first.state, "live");
  assert.equal((await r.state()).draft?.files[0]?.path, "b.js");

  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  const second = await page.next((f) => f.files.some((file) => file.path === "a.js"));
  assert.deepEqual(added(second, "a.js"), [
    [0, "TWO\n"],
    [0, "four\n"],
  ]);
  assert.equal(second.prevRev, first.rev);

  // Back as the plan has it, the file leaves the draft.
  r.repo.write("b.js", twoCommits.work["b.js"]);
  await page.next((f) => f.gone.some((path) => path === "b.js"));
  assert.deepEqual(
    (await r.state()).draft?.files.map((f) => f.path),
    ["a.js"],
  );
  // A committed draft is still the draft: the tree did not change.
  r.repo.git("commit", "--quiet", "--all", "--message", "fix");
  r.repo.write("a.js", "one\nTWO\nthree\nfive\n");
  const after = await page.next((f) => added(f, "a.js").some(([, line]) => line === "five\n"));
  assert.equal(after.state, "live");
  assert.ok(!listener.heard().includes("event: draft"), listener.heard());
  const polled = await (await fetch(`${r.url}api/events?since=0&timeout=100`)).text();
  assert.ok(!polled.includes("BETA fixed"), polled);
});

test("untracked and secret files are named, and their words are never sent or saved", async (t) => {
  const r = await review(t, twoCommits.base, twoCommits.work);
  const page = await r.follow();
  r.repo.write("notes.txt", `${SECRET}\n`);
  r.repo.write(".env", `TOKEN=${SECRET}\n`);
  r.repo.git("add", ".env");
  r.repo.write("a.js", "one\nTWO\nthree\nfour\n");
  await page.next((f) => f.names.some((n) => n.path === ".env") && f.files.length > 0);
  const { draft, text } = await r.state();
  assert.deepEqual(
    draft?.names.map((n) => [n.path, n.why]),
    [
      [".env", "secret"],
      ["notes.txt", "untracked"],
    ],
  );
  assert.ok(!page.heard().includes(SECRET));
  assert.ok(!text.includes(SECRET));
  // Nothing follow-me wrote holds them; grep exits 1 when it finds nothing.
  assert.throws(() => execFileSync("grep", ["-rl", SECRET, r.dir, r.home], { stdio: "pipe" }));
});

test("links, pipes, binary and huge files are named, not followed or shown", async (t) => {
  const outside = mkdtempSync(join(tmpdir(), "follow-me-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, "c.js"), `${SECRET}\n`);
  const base = { "a.js": A, "b.js": B, "dir/c.js": "c\n", "d.bin": "d\n", "e.js": "e\n" };
  const work = {
    "a.js": "one\n2\nthree\n",
    "b.js": "alpha\n2\ngamma\n",
    "dir/c.js": "c2\n",
    "d.bin": "d2\n",
    "e.js": "e2\n",
  };
  const r = await review(t, base, work);
  const page = await r.follow();
  const at = (path: string) => join(r.repo.dir, path);
  rmSync(at("a.js"));
  symlinkSync(join(outside, "c.js"), at("a.js"));
  rmSync(at("b.js"));
  execFileSync("mkfifo", [at("b.js")]);
  rmSync(at("dir"), { recursive: true });
  symlinkSync(outside, at("dir"));
  r.repo.write("d.bin", new Uint8Array([1, 0, 2]));
  r.repo.write("e.js", "x".repeat(2_000_000));
  // The pipe's event alone need not arrive; the next save looks at everything that changed.
  await page.next((f) => f.names.length >= 5);
  const { draft, text } = await r.state();
  assert.deepEqual(
    draft?.names.filter((n) => n.why !== "untracked").map((n) => [n.path, n.why]),
    [
      ["a.js", "link"],
      ["b.js", "special"],
      ["d.bin", "binary"],
      ["dir/c.js", "link"],
      ["e.js", "too-big"],
    ],
  );
  assert.ok(!page.heard().includes(SECRET));
  assert.ok(!text.includes(SECRET));
});

test("someone else's branch has no draft, and nothing of its tree is saved", async (t) => {
  const r = await review(t, twoCommits.base, twoCommits.work, { stranger: true });
  const page = await r.follow();
  r.repo.write("a.js", "one\nedited by hand\nthree\n");
  r.repo.write("notes.txt", "mine\n");
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.equal((await r.state()).draft, null);
  assert.ok(!page.heard().includes("event: draft"));
  assert.ok(!existsSync(join(r.dir, "reviews", "v1.view.json")));
});

test("the draft pauses on another branch and during a rebase, and picks up again", async (t) => {
  const r = await review(t, twoCommits.base, twoCommits.work);
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO more\nthree\n");
  await page.next((f) => f.files.length > 0);
  r.repo.git("stash", "--quiet");

  r.repo.git("checkout", "--quiet", "-b", "other");
  const away = await page.next((f) => f.state === "paused");
  assert.equal(away.reason, "another branch is checked out");
  // The files last seen stay.
  assert.equal((await r.state()).draft?.state, "paused");
  r.repo.git("checkout", "--quiet", "feat");
  await page.next((f) => f.state === "live");

  // A rebase that stops on a conflict.
  r.repo.git("checkout", "--quiet", "-b", "theirs", "main");
  r.repo.commit("theirs", { "a.js": "one\nTHEIRS\nthree\n" });
  r.repo.git("checkout", "--quiet", "feat");
  assert.throws(() => r.repo.git("rebase", "theirs"));
  // The other branch was paused on too, so wait for this reason by name.
  await page.next((f) => f.reason === "a merge, rebase or cherry-pick is in progress");
  r.repo.git("rebase", "--abort");
  await page.next((f) => f.state === "live");
});

test("a rename storm and a new node_modules settle into what is there", async (t) => {
  const many = Object.fromEntries(
    Array.from({ length: 300 }, (_, i) => [`src/f${i}.js`, `export const n = ${i};\n`]),
  );
  const work = Object.fromEntries(Object.entries(many).map(([p, s]) => [p, `${s}// more\n`]));
  const r = await review(t, many, work);
  const page = await r.follow();
  renameSync(join(r.repo.dir, "src"), join(r.repo.dir, "moved"));
  mkdirSync(join(r.repo.dir, "node_modules", "dep"), { recursive: true });
  for (let i = 0; i < 500; i++) {
    writeFileSync(join(r.repo.dir, "node_modules", "dep", `${i}.js`), "x\n");
  }
  await page.next((f) => f.files.length + (f.more > 0 ? 1 : 0) > 0 && f.names.length > 0);
  renameSync(join(r.repo.dir, "moved"), join(r.repo.dir, "src"));
  r.repo.write("src/f0.js", "export const n = 0;\n// changed after the storm\n");
  await page.next((f) => f.files.some((file) => file.path === "src/f0.js"));
  const settled = async () => (await r.state()).draft;
  const deadline = Date.now() + 8_000;
  while ((await settled())?.files.length !== 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const draft = await settled();
  assert.deepEqual(
    draft?.files.map((f) => f.path),
    ["src/f0.js"],
  );
  assert.deepEqual(draft?.names, [{ path: "node_modules/", why: "untracked" }]);
});

test("nothing the watched tree names in its git config is run", async (t) => {
  const r = await review(t, twoCommits.base, twoCommits.work);
  const marker = join(r.home, "ran");
  const program = join(r.home, "program.sh");
  writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
  chmodSync(program, 0o755);
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO 2\nthree\n");
  await page.next((f) => f.files.length > 0);
  r.repo.write(".gitattributes", "*.js filter=trap\n");
  for (const key of ["filter.trap.clean", "filter.trap.smudge", "core.fsmonitor"]) {
    r.repo.git("config", key, program);
  }
  rmSync(marker, { force: true });
  // A reload reads the whole tree again, the index and the untracked files included.
  const reloaded = await r.follow();
  r.repo.write("b.js", "alpha\nBETA 2\ngamma\n");
  const frame = await reloaded.next((f) => f.names.some((n) => n.path === "b.js"));
  assert.deepEqual(frame.names.find((n) => n.path === "b.js")?.why, "filtered");
  assert.ok(!existsSync(marker), "a program from the tree's git config ran");
});

test("a draft that takes too long pauses, and the review goes on", async (t) => {
  const r = await review(t, twoCommits.base, twoCommits.work, {
    env: { FOLLOW_ME_DRAFT_JOB_MS: "1" },
  });
  const page = await r.follow();
  const stopped = await page.next((f) => f.state === "paused");
  assert.equal(stopped.reason, "follow-me could not read the working tree");
  const posted = await fetch(`${r.url}api/comments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      anchor: { kind: "plan" },
      context: { commitMessage: "", path: null },
      body: "still here?",
    }),
  });
  assert.equal(posted.status, 201);
});

test("after a failed read the draft comes back as the tree is, with nothing left over", async (t) => {
  const r = await review(t, twoCommits.base, twoCommits.work);
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO again\nthree\n");
  await page.next((f) => f.files.length > 0);
  const head = join(r.repo.dir, ".git", "HEAD");
  chmodSync(head, 0);
  r.repo.write("b.js", "alpha\nBETA again\ngamma\n");
  const stopped = await page.next((f) => f.state === "paused");
  assert.equal(stopped.reason, "follow-me could not read the working tree");
  // The tree goes back to the plan while nothing can read it.
  r.repo.write("a.js", twoCommits.work["a.js"]);
  r.repo.write("b.js", twoCommits.work["b.js"]);
  chmodSync(head, 0o644);
  const back = await page.next((f) => f.state === "live");
  assert.deepEqual(back.gone, ["a.js"]);
  assert.deepEqual((await r.state()).draft?.files, []);
});

test("a tracked file too large to hash is not listed until it changes", async (t) => {
  const big = "x".repeat(33_000_000);
  const r = await review(
    t,
    { "a.js": A, "big.bin": big },
    { "a.js": "one\nTWO\nthree\n", "big.bin": big },
  );
  const page = await r.follow();
  r.repo.write("a.js", "one\nTWO more\nthree\n");
  const frame = await page.next((f) => f.files.length > 0);
  assert.deepEqual(frame.names, []);
  r.repo.write("big.bin", `${big}y`);
  const grown = await page.next((f) => f.names.length > 0);
  assert.deepEqual(grown.names, [{ path: "big.bin", why: "too-big" }]);
});
