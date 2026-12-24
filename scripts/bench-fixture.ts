// The large branch the benchmarks measure on: 50 commits over 200 changed files in a repo of
// 3,200 tracked files, with a draft that a scripted agent would have written. No model is involved.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));
const TRACKED = 3200;
const CHANGED = 200;
const PER_COMMIT = 4;

export type Env = Readonly<Record<string, string | undefined>>;

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

type Kind = "ts" | "js" | "json" | "py" | "sh";

/** Mostly TypeScript and JavaScript, as in the branches this tool is used on. */
function kindOf(n: number): Kind {
  if (n % 64 === 63) return "py";
  if (n % 64 === 62) return "sh";
  if (n % 16 === 15) return "json";
  return n % 6 === 5 ? "js" : "ts";
}

function block(kind: Kind, n: number, m: number): string[] {
  if (kind === "py") {
    return [
      `def total_${n}_${m}(items):`,
      `    """Sum the weighted ids of the items."""`,
      "    result = 0",
      "    for item in items:",
      `        result += item["id"] * ${m + 2}`,
      "    return result",
      "",
    ];
  }
  if (kind === "sh") return [`total_${n}_${m}() {`, `  echo "item ${n} $1" | wc -c`, "}", ""];
  const typed = kind === "ts";
  const items = typed ? `items: readonly Item${n}[]` : "items";
  const returns = typed ? ": number" : "";
  return [
    `/** The weighted total of group ${m}; weights come from the table above. */`,
    `export function total_${n}_${m}(${items})${returns} {`,
    "  let sum = 0;",
    "  for (const item of items) {",
    `    if (item.label.startsWith("skip-${m}")) continue;`,
    `    sum += item.id * ${m + 2} + Math.max(item.label.length, ${n % 7});`,
    "  }",
    `  return sum > ${1000 + m} ? sum - ${m} : sum;`,
    "}",
    "",
  ];
}

function source(kind: Kind, n: number, blocks: number): string {
  if (kind === "json") {
    const entries = Array.from({ length: blocks * 8 }, (_, i) => `  "key_${n}_${i}": ${i}`);
    return `{\n${entries.join(",\n")}\n}\n`;
  }
  const head =
    kind === "ts"
      ? [`export type Item${n} = { readonly id: number; readonly label: string };`, ""]
      : [];
  const body = Array.from({ length: blocks }, (_, m) => block(kind, n, m)).flat();
  return [...head, ...body].join("\n");
}

function pathOf(n: number): string {
  return `src/area${n % 10}/module-${String(n).padStart(3, "0")}.${kindOf(n)}`;
}

/** Builds the fixture in an empty folder: a base on main and the change on `feature`. */
export function makeBenchRepo(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "bench");
  git(dir, "config", "user.email", "bench@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  for (let n = 0; n < CHANGED; n++) write(dir, pathOf(n), source(kindOf(n), n, 3));
  for (let n = CHANGED; n < TRACKED; n++) {
    write(dir, `vendor/pack${n % 40}/file-${n}.ts`, `export const value${n} = ${n};\n`);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "switch", "-q", "-c", "feature");
  for (let n = 0; n < CHANGED; n++) write(dir, pathOf(n), source(kindOf(n), n, 8));
  git(dir, "commit", "-q", "-a", "-m", "the whole change");
}

/** Removes everything follow-me wrote and writes the 50-commit draft again. */
export function resetBenchRepo(dir: string, env: Env): void {
  rmSync(join(dir, ".follow-me"), { recursive: true, force: true });
  for (const branch of git(dir, "branch", "--list", "feature-split", "--format=%(refname:short)")
    .split("\n")
    .filter((b) => b !== "")) {
    git(dir, "branch", "-q", "-D", branch);
  }
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: "utf8", env });
  run("extract");
  run("plan", "--naive");
  const path = join(dir, ".follow-me", "feature", "draft.json");
  const draft: unknown = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify(grouped(draft)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The naive draft's one commit per file, four files to a commit. */
function grouped(draft: unknown): unknown {
  if (!isRecord(draft) || !Array.isArray(draft["commits"])) throw new Error("no commits in draft");
  const units = draft["commits"].flatMap((c: unknown) =>
    isRecord(c) && Array.isArray(c["units"]) ? [c["units"]] : [],
  );
  const commits = Array.from({ length: Math.ceil(units.length / PER_COMMIT) }, (_, i) => ({
    message: `feat: step ${i + 1} of the totals`,
    narration: `I add the totals of group ${i + 1}.`,
    units: units.slice(i * PER_COMMIT, (i + 1) * PER_COMMIT).flat(),
  }));
  return { ...draft, commits };
}
