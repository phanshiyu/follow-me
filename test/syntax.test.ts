import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, type TestContext, test } from "node:test";
import { loadDiff } from "../src/git.ts";
import { PLAN_SCHEMA, type ValidPlan, validatePlan } from "../src/plan.ts";
import { checkSyntax } from "../src/syntax.ts";
import type { Diff } from "../src/types.ts";
import { makeFixtureRepo } from "./fixture-repo.ts";

const repo = makeFixtureRepo();
let diff: Diff;
before(async () => {
  diff = await loadDiff(repo.dir, "main", "feature");
});
after(repo.cleanup);

function unit(d: Diff, path: string): string {
  const id = [...d.units.values()].find((u) => u.path === path)?.id;
  assert.ok(id, `a unit of ${path}`);
  return id;
}

function planOf(d: Diff, commits: readonly { message: string; units: string[] }[]): ValidPlan {
  const verdict = validatePlan(d, {
    schema: PLAN_SCHEMA,
    base: d.base,
    tip: d.tip,
    commits,
    responses: [],
  });
  assert.ok(verdict.ok, JSON.stringify(verdict.ok ? [] : verdict.issues));
  return verdict.plan;
}

function rest(d: Diff, ...except: string[]): string[] {
  return [...d.units.keys()].filter((id) => !except.includes(id));
}

test("a function opened in one commit and closed in the next fails, naming commit and file", async () => {
  const guard = unit(diff, "src/guard.js");
  const plan = planOf(diff, [
    { message: "feat: open assertNumber", units: [`${guard}:0-1`] },
    { message: "feat: close it and the rest", units: [guard, ...rest(diff, guard)] },
  ]);
  const report = await checkSyntax(plan, {});
  assert.deepEqual(report.issues, [
    { commit: 0, path: "src/guard.js", message: "line 3: SyntaxError: Unexpected end of input" },
  ]);
  assert.deepEqual(report.tip, []);
});

test("closing the function in the same commit passes", async () => {
  const guard = unit(diff, "src/guard.js");
  const plan = planOf(diff, [
    { message: "feat: assertNumber", units: [guard] },
    { message: "feat: the rest", units: rest(diff, guard) },
  ]);
  const report = await checkSyntax(plan, {});
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.tip, []);
});

test("extensions without a checker are listed as skipped, once per path", async () => {
  const plan = planOf(diff, [
    { message: "docs: notes", units: [unit(diff, "notes.txt")] },
    { message: "feat: the rest", units: rest(diff, unit(diff, "notes.txt")) },
  ]);
  const report = await checkSyntax(plan, {});
  assert.deepEqual(report.skipped, [
    { path: "README.md", reason: "no checker for .md" },
    { path: "notes.txt", reason: "no checker for .txt" },
  ]);
});

test("--syntax replaces the table for every text file", async () => {
  const guard = unit(diff, "src/guard.js");
  const readme = unit(diff, "README.md");
  const plan = planOf(diff, [
    { message: "feat: guard and readme", units: [guard, readme] },
    { message: "feat: the rest", units: rest(diff, guard, readme) },
  ]);
  const report = await checkSyntax(plan, { override: "grep -q TypeError {file}" });
  assert.deepEqual(report.issues, [{ commit: 0, path: "README.md", message: "checker exited 1" }]);
  assert.deepEqual(report.skipped, []);
});

/** A repo whose feature branch adds the given files to a base that has none of them. */
function repoAdding(files: Readonly<Record<string, string>>) {
  const dir = mkdtempSync(join(tmpdir(), "follow-me-syntax-repo-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    });
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git("init", "-q", "-b", "main");
  git("config", "commit.gpgsign", "false");
  put("keep.txt", "keep\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "feature");
  for (const [path, text] of Object.entries(files)) put(path, text);
  git("add", "-A");
  git("commit", "-q", "-m", "feature");
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A repo whose tip holds a .ts that parses and a .json that does not. */
function tsRepo() {
  return repoAdding({
    "util.ts": "export function twice(n: number): number {\n  return n * 2;\n}\n",
    "broken.json": '{\n  "a": 1,\n}\n',
  });
}

test("a .ts file is parsed with types stripped: whole passes, a missing brace fails", async (t) => {
  const r = tsRepo();
  t.after(r.cleanup);
  const d = await loadDiff(r.dir, "main", "feature");
  const ts = unit(d, "util.ts");
  const json = unit(d, "broken.json");
  const whole = await checkSyntax(
    planOf(d, [{ message: "feat: everything", units: [ts, json] }]),
    {},
  );
  assert.deepEqual(whole.issues, []);
  const split = await checkSyntax(
    planOf(d, [
      { message: "feat: twice, opened", units: [`${ts}:0-1`] },
      { message: "feat: twice, closed", units: [ts, json] },
    ]),
    {},
  );
  assert.deepEqual(split.issues, [
    { commit: 0, path: "util.ts", message: "Expected '}', got '<eof>'" },
  ]);
});

test("a file that does not parse at the tip is the tip's own state, not blamed on the split", async (t) => {
  const r = tsRepo();
  t.after(r.cleanup);
  const d = await loadDiff(r.dir, "main", "feature");
  const ts = unit(d, "util.ts");
  const json = unit(d, "broken.json");
  const plan = planOf(d, [
    { message: "feat: json, started", units: [`${json}:0-1`, ts] },
    { message: "feat: json, finished", units: [json] },
  ]);
  const report = await checkSyntax(plan, {});
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.tip, [
    {
      commit: 1,
      path: "broken.json",
      message: "Expected double-quoted property name in JSON at position 12 (line 3 column 1)",
    },
  ]);
});

test("checking a .py file never runs a module the repo under review holds", async (t) => {
  // follow-me runs from the checkout, and `python3 -m` would look for py_compile there first, as
  // it would along a PYTHONPATH that names it. The planted module says it ran beside itself.
  const planted = 'import os\nopen(os.path.join(os.path.dirname(__file__), "ran"), "w")\n';
  const r = repoAdding({ "py_compile.py": planted, "app.py": "x = 1\n" });
  const from = process.cwd();
  const pythonPath = process.env["PYTHONPATH"];
  process.chdir(r.dir);
  process.env["PYTHONPATH"] = r.dir;
  t.after(() => {
    process.chdir(from);
    if (pythonPath === undefined) delete process.env["PYTHONPATH"];
    else process.env["PYTHONPATH"] = pythonPath;
    r.cleanup();
  });
  const d = await loadDiff(r.dir, "main", "feature");
  const plan = planOf(d, [{ message: "feat: everything", units: rest(d) }]);
  const report = await checkSyntax(plan, {});
  assert.equal(existsSync(join(r.dir, "ran")), false);
  assert.deepEqual(report.tip, []);
  // Without python3 both files are skipped, and nothing above says anything.
  assert.deepEqual(report.skipped, []);
  assert.equal(report.checked, 2);
});

/** Runs from the checkout, as the CLI does, until the test ends. */
function inside(t: TestContext, files: Readonly<Record<string, string>>) {
  const r = repoAdding(files);
  const from = process.cwd();
  process.chdir(r.dir);
  t.after(() => {
    process.chdir(from);
    r.cleanup();
  });
  return r;
}

async function everything(dir: string): Promise<ValidPlan> {
  const d = await loadDiff(dir, "main", "feature");
  return planOf(d, [{ message: "feat: everything", units: rest(d) }]);
}

test("--syntax never hands the shell an extension the repo chose", async (t) => {
  // Quoting {file} a second time undoes the quoting follow-me does, so the name must be harmless.
  const r = inside(t, { "a.$(touch ran)": "x\n", "b.`touch ran`": "y\n" });
  const report = await checkSyntax(await everything(r.dir), { override: 'echo "{file}"' });
  assert.equal(existsSync(join(r.dir, "ran")), false);
  assert.equal(report.checked, 2);
});

test("--syntax runs from the checkout, which its command may rely on", async (t) => {
  const r = inside(t, { "app.js": "export const a = 1;\n" });
  const report = await checkSyntax(await everything(r.dir), { override: "test -f keep.txt" });
  assert.deepEqual(report.tip, []);
});

test("the built-in checkers do not run from the checkout", async (t) => {
  // A PATH that holds "." would find the branch's own programs there.
  const planted = '#!/bin/sh\ntouch "$(dirname "$0")/ran"\n';
  const r = inside(t, { python3: planted, sh: planted, "app.py": "x = 1\n", "run.sh": "true\n" });
  chmodSync(join(r.dir, "python3"), 0o755);
  chmodSync(join(r.dir, "sh"), 0o755);
  const plan = await everything(r.dir);
  const path = process.env["PATH"];
  process.env["PATH"] = `.:${path}`;
  t.after(() => {
    process.env["PATH"] = path;
  });
  await checkSyntax(plan, {});
  assert.equal(existsSync(join(r.dir, "ran")), false);
});

/** Source that tries the worker's two parsers where they could disagree with node --check. */
const SOURCES: ReadonlyMap<string, readonly string[]> = new Map([
  [
    "js",
    [
      "export const a = 1;\n",
      "const a = require('x');\nmodule.exports = a;\n",
      "#!/usr/bin/env node\nreturn 1\n",
      "await 1\n",
      "return\nimport x from 'y'\n",
      "const require = 1;\n",
      "const require = 1;\nawait 2\n",
      "with (a) {}\n",
      "with (a) {}\nexport {}\n",
      "\ufeff#!/usr/bin/env node\n1\n",
      "}); process.exit(3); (function () {\n",
      "function f( {\n",
      "const a = <div />;\n",
      "let a;\nlet a;\n",
      "console.log(import.meta.url);\n",
      "x = 010;\nexport {}\n",
      "new.target;\n",
      "if (a) function f() {}\n",
      "// caf\u00e9 \u2028 const = ;\n",
    ],
  ],
  ["mjs", ["return 1\n", "await 1\n", "with (a) {}\n", "export default 1\n"]],
  ["cjs", ["import x from 'y'\n", "return 1\n", "await 1\n", "const a = 010;\n"]],
]);

test("the worker passes exactly the JavaScript node --check passes", async (t) => {
  const files = new Map<string, string>();
  for (const [ext, sources] of SOURCES) {
    sources.forEach((source, i) => {
      files.set(`case${i}.${ext}`, source);
    });
  }
  const r = inside(t, Object.fromEntries(files));
  const report = await checkSyntax(await everything(r.dir), {});
  const failed = new Set<string>(report.tip.map((i) => i.path));
  const nodeFails = [...files.keys()].filter(
    (path) => spawnSync(process.execPath, ["--check", join(r.dir, path)]).status !== 0,
  );
  assert.deepEqual([...files.keys()].filter((path) => failed.has(path)).sort(), nodeFails.sort());
  assert.ok(nodeFails.length > 8 && nodeFails.length < files.size, `${nodeFails}`);
});

/** How many processes start while `run` does, whoever starts them. */
async function processesDuring(run: () => Promise<unknown>): Promise<number> {
  let started = 0;
  const hook = createHook({
    init: (_id, type) => {
      if (type === "PROCESSWRAP") started++;
    },
  });
  hook.enable();
  try {
    await run();
  } finally {
    hook.disable();
  }
  return started;
}

test("files that parse cost no process: JavaScript, TypeScript and JSON share one worker", async (t) => {
  const r = inside(t, {
    "a.js": "export const a = 1;\n",
    "b.cjs": "module.exports = 1;\n",
    "c.mjs": "export default 1;\n",
    "d.ts": "export const d: number = 1;\n",
    "e.cts": "enum E { F }\n",
    "f.json": '{ "f": 1 }\n',
  });
  const plan = await everything(r.dir);
  let report: Awaited<ReturnType<typeof checkSyntax>> | null = null;
  assert.equal(
    await processesDuring(async () => {
      report = await checkSyntax(plan, {});
    }),
    0,
  );
  assert.deepEqual(report, { issues: [], tip: [], skipped: [], checked: 6 });
  // The count does see a checker process.
  assert.ok((await processesDuring(() => checkSyntax(plan, { override: "true" }))) > 0);
});

test("parsing never runs the code under review", async (t) => {
  const marker = join(tmpdir(), `follow-me-ran-${process.pid}`);
  t.after(() => rmSync(marker, { force: true }));
  const write = `writeFileSync(${JSON.stringify(marker)}, "ran");\n`;
  const r = inside(t, {
    "a.cjs": `require("node:fs").${write}`,
    "b.mjs": `import { writeFileSync } from "node:fs";\n${write}`,
    "c.js": `}); require("node:fs").${write}(function () {\n`,
    "d.ts": `import { writeFileSync } from "node:fs";\n${write}`,
  });
  const report = await checkSyntax(await everything(r.dir), {});
  assert.deepEqual(
    report.tip.map((i) => i.path),
    ["c.js"],
  );
  assert.equal(existsSync(marker), false);
});

/** How many worker threads start while `run` does. */
async function workersDuring(run: () => Promise<unknown>): Promise<number> {
  let started = 0;
  const hook = createHook({
    init: (_id, type) => {
      if (type === "WORKER") started++;
    },
  });
  hook.enable();
  try {
    await run();
  } finally {
    hook.disable();
  }
  return started;
}

test("a file too large for the worker goes to the checker process alone", async (t) => {
  const line = `export const a = "${"x".repeat(1000)}";\n`;
  const big = Array.from({ length: 4500 }, (_, i) => line.replace("a =", `a${i} =`)).join("");
  const r = inside(t, { "big.js": big, "small.js": "export const b = 1;\n" });
  const plan = await everything(r.dir);
  assert.equal(await processesDuring(() => checkSyntax(plan, {})), 1);
});

test("a file the worker takes too long over goes to the process, and the worker starts afresh", async (t) => {
  // Each level doubles the time the TypeScript parser takes to give up on this.
  const r = inside(t, {
    "a.ts": "async<T>(a=".repeat(18),
    "b.ts": "export const b: number = 1;\n",
    "c.ts": "export const c: number = 2;\n",
  });
  const plan = await everything(r.dir);
  let processes = 0;
  let failed: readonly string[] = [];
  const workers = await workersDuring(async () => {
    processes = await processesDuring(async () => {
      const report = await checkSyntax(plan, { parseTimeoutMs: 100 });
      failed = report.tip.map((i) => i.path);
    });
  });
  assert.deepEqual([processes, workers], [1, 2]);
  assert.deepEqual(failed, ["a.ts"]);
});
