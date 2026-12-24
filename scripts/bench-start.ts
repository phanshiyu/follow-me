// Times `follow-me` on the large branch: until the review URL is printed, and until it returns.
// usage: node scripts/bench-start.ts <fixture-dir> [runs]
// Prints numbers and gates nothing; run it on a quiet machine and again on a loaded one.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeBenchRepo, resetBenchRepo } from "./bench-fixture.ts";

const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));

function stopServer(home: string): void {
  try {
    const record: unknown = JSON.parse(readFileSync(join(home, "server.json"), "utf8"));
    if (typeof record === "object" && record !== null && "pid" in record) {
      if (typeof record.pid === "number") process.kill(record.pid);
    }
  } catch {
    // No server ran.
  }
}

async function once(dir: string): Promise<{ readonly url: number; readonly done: number }> {
  const home = mkdtempSync(join(tmpdir(), "follow-me-bench-"));
  const env = { ...process.env, HOME: home, FOLLOW_ME_HOME: join(home, "state") };
  try {
    resetBenchRepo(dir, env);
    const started = performance.now();
    const child = spawn(process.execPath, [BIN, "--no-open", "--wait", "0"], { cwd: dir, env });
    let out = "";
    let url = 0;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
      if (url === 0 && /follow-me (code )?review: http/.test(out))
        url = performance.now() - started;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
    });
    const code = await new Promise((done) => child.on("close", done));
    if (code !== 0 || url === 0) throw new Error(`follow-me exited ${code}:\n${out}`);
    return { url, done: performance.now() - started };
  } finally {
    stopServer(join(home, "state"));
    rmSync(home, { recursive: true, force: true });
  }
}

function median(values: readonly number[]): number {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

const [dirArg, runsArg] = process.argv.slice(2);
if (dirArg === undefined)
  throw new Error("usage: node scripts/bench-start.ts <fixture-dir> [runs]");
const dir = resolve(dirArg);
if (!existsSync(join(dir, ".git"))) makeBenchRepo(dir);
const runs = Number(runsArg ?? 3);
const results = [];
for (let i = 0; i < runs; i++) results.push(await once(dir));
const ms = (n: number) => `${Math.round(n)} ms`;
process.stdout.write(
  `load average ${loadavg()[0]?.toFixed(1)}, ${runs} runs, medians\n` +
    `URL printed:      ${ms(median(results.map((r) => r.url)))}\n` +
    `command returned: ${ms(median(results.map((r) => r.done)))}\n`,
);
