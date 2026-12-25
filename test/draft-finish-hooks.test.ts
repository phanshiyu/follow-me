/**
 * The finish through the hook tool most repositories use. lint-staged stashes what is unstaged,
 * rewrites and re-adds files, all against the index the finish gives it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRepoPath } from "../src/diff.ts";
import {
  base,
  drafted,
  finish,
  fixedA,
  head,
  hook,
  index,
  reason,
  split,
  tip,
} from "./draft-finishing.ts";
import { review } from "./draft-review.ts";
import type { TempRepo } from "./temp-repo.ts";

const LINT_STAGED = fileURLToPath(
  new URL("../node_modules/lint-staged/bin/lint-staged.js", import.meta.url),
);

/** A check that fails on "debugger" and rewrites "let " to "const ". */
const CHECK = `const fs = require("node:fs");
for (const file of process.argv.slice(2)) {
  const text = fs.readFileSync(file, "utf8");
  if (text.includes("debugger")) { console.error("no debugger statements"); process.exit(1); }
  if (text.includes("let ")) fs.writeFileSync(file, text.replaceAll("let ", "const "));
}
`;

const setUp = (repo: TempRepo) => {
  repo.write("check.cjs", CHECK);
  repo.write(".lintstagedrc.json", '{ "*.ts": "node check.cjs" }\n');
  repo.write(".env", "TOKEN=placeholder\n");
};

async function open(t: TestContext) {
  const r = await review(t, base, tip, {
    beforeBase: setUp,
    commits: [["a.ts"], ["b.ts"]],
  });
  await r.follow();
  hook(r, "pre-commit", `"${process.execPath}" "${LINT_STAGED}"`);
  return r;
}

const onDisk = (r: Awaited<ReturnType<typeof open>>, path: string) =>
  readFileSync(join(r.repo.dir, path), "utf8");

const LEAVE = { leaveOut: [".env"].filter(isRepoPath) };

test("lint-staged passing keeps what was not committed, unstaged and unstashed", async (t) => {
  const r = await open(t);
  r.repo.write("a.ts", fixedA);
  r.repo.write(".env", "TOKEN=mine\n");
  r.repo.write("scratch.txt", "notes\n");
  const draft = await drafted(r, ["a.ts", ".env", "scratch.txt"]);
  const done = await finish(r, draft, {
    leaveOut: [".env", "scratch.txt"].filter(isRepoPath),
  });
  assert.equal(done.state, "done", reason(done));
  assert.equal(onDisk(r, ".env"), "TOKEN=mine\n");
  assert.equal(onDisk(r, "scratch.txt"), "notes\n");
  assert.equal(r.repo.git("status", "--porcelain"), " M .env\n?? scratch.txt\n");
  assert.equal(r.repo.git("stash", "list"), "");
  assert.equal(split(r), fixedA);
});

test("lint-staged rewriting a file stops the finish, and its version commits next", async (t) => {
  const r = await open(t);
  const written = `${fixedA}let late = 1;\n`;
  const formatted = `${fixedA}const late = 1;\n`;
  r.repo.write("a.ts", written);
  r.repo.write(".env", "TOKEN=mine\n");
  const draft = await drafted(r, ["a.ts", ".env"]);
  const before = [head(r), head(r, "feat-split"), index(r)];
  assert.match(reason(await finish(r, draft, LEAVE)), /pre-commit hook changed a\.ts/);
  assert.deepEqual([head(r), head(r, "feat-split"), index(r)], before);
  assert.equal(onDisk(r, "a.ts"), formatted);
  assert.equal(onDisk(r, ".env"), "TOKEN=mine\n");
  assert.equal(r.repo.git("stash", "list"), "");
  // The page reads the rewrite, and what it then shows is what gets committed.
  const deadline = Date.now() + 10_000;
  let next = draft;
  while (next.content === draft.content && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    next = (await r.state()).draft ?? draft;
  }
  const done = await finish(r, next, LEAVE);
  assert.equal(done.state, "done", reason(done));
  assert.equal(split(r), formatted);
});

test("lint-staged failing says why and changes nothing", async (t) => {
  const r = await open(t);
  r.repo.write("a.ts", `${fixedA}debugger;\n`);
  r.repo.write(".env", "TOKEN=mine\n");
  const draft = await drafted(r, ["a.ts", ".env"]);
  const before = [head(r), head(r, "feat-split"), index(r)];
  assert.match(reason(await finish(r, draft, LEAVE)), /no debugger statements/);
  assert.deepEqual([head(r), head(r, "feat-split"), index(r)], before);
  assert.equal(onDisk(r, "a.ts"), `${fixedA}debugger;\n`);
  assert.equal(onDisk(r, ".env"), "TOKEN=mine\n");
});
