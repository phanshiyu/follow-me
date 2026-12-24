// Times a save until its draft event reaches a page, on the large branch, and reads the review
// server's CPU time while nothing changes.
// usage: node scripts/bench-draft.ts <fixture-dir> [saves] [idle-seconds]
// Prints numbers and gates nothing; run it on a quiet machine and again on a loaded one.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeBenchRepo, resetBenchRepo } from "./bench-fixture.ts";

const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));

const [dirArg, savesArg, idleArg] = process.argv.slice(2);
if (dirArg === undefined) {
  throw new Error("usage: node scripts/bench-draft.ts <fixture-dir> [saves] [idle-seconds]");
}
const dir = resolve(dirArg);
if (!existsSync(join(dir, ".git"))) makeBenchRepo(dir);
const saves = Number(savesArg ?? 30);
const idle = Number(idleArg ?? 60);

const home = mkdtempSync(join(tmpdir(), "follow-me-bench-"));
const env = {
  ...process.env,
  HOME: home,
  FOLLOW_ME_HOME: join(home, "state"),
  FOLLOW_ME_IDLE_MS: "600000",
};
const run = (...args: string[]): string =>
  spawnSync(process.execPath, [BIN, ...args], { cwd: dir, env, encoding: "utf8" }).stdout;

/** CPU time a process has used, in seconds, from ps's [[h:]m:]s. */
function cpuSeconds(pid: number): number {
  const time = execFileSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" });
  return time
    .trim()
    .split(":")
    .reduce((total, part) => total * 60 + Number(part), 0);
}

function percentile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0);
}

try {
  resetBenchRepo(dir, env);
  const url = /review: (http\S+)/.exec(run("--no-open", "--wait", "0"))?.[1];
  if (url === undefined) throw new Error("follow-me printed no review URL");
  const record: unknown = JSON.parse(readFileSync(join(home, "state", "server.json"), "utf8"));
  const pid = typeof record === "object" && record !== null && "pid" in record ? record.pid : null;
  if (typeof pid !== "number") throw new Error("no server pid");

  // Every draft frame the page stream carries, newest last.
  const abort = new AbortController();
  const response = await fetch(`${url}api/events/stream?since=0&presence=1`, {
    signal: abort.signal,
  });
  if (response.body === null) throw new Error("no stream");
  let seen = "";
  let wake: () => void = () => {};
  const reading = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of response.body ?? []) {
      seen += decoder.decode(chunk, { stream: true });
      wake();
    }
  })().catch(() => {});

  /** Waits until the stream holds `marker`, and drops what came before it. */
  const until = async (marker: string): Promise<boolean> => {
    const deadline = Date.now() + 30_000;
    while (!seen.includes(marker)) {
      if (Date.now() > deadline) return false;
      await new Promise<void>((done) => {
        wake = done;
        setTimeout(done, 50);
      });
    }
    seen = "";
    return true;
  };

  const tracked = execFileSync("git", ["diff", "--name-only", "main", "feature"], {
    cwd: dir,
    encoding: "utf8",
  })
    .split("\n")
    .filter((path) => path.endsWith(".ts"));
  const originals = new Map<string, string>();
  const times: number[] = [];
  let first = 0;
  // The page opens first, so the first save measures a tree already read.
  await new Promise((done) => setTimeout(done, 3_000));
  for (let i = 0; i < saves; i++) {
    const path = join(dir, tracked[i % tracked.length] ?? "");
    const text = originals.get(path) ?? readFileSync(path, "utf8");
    originals.set(path, text);
    const marker = `bench-save-${i}`;
    const started = performance.now();
    writeFileSync(path, `${text}// ${marker}\n`);
    if (!(await until(marker))) throw new Error(`no draft event for ${path}`);
    const took = performance.now() - started;
    if (i === 0) first = took;
    else times.push(took);
    await new Promise((done) => setTimeout(done, 200));
  }
  for (const [path, text] of originals) writeFileSync(path, text);

  await new Promise((done) => setTimeout(done, 3_000));
  const before = cpuSeconds(pid);
  await new Promise((done) => setTimeout(done, idle * 1000));
  const used = cpuSeconds(pid) - before;
  abort.abort();
  await reading;

  process.stdout.write(
    `load average ${loadavg()[0]?.toFixed(1)}, ${saves} saves\n` +
      `first save to event: ${Math.round(first)} ms\n` +
      `save to event:       p50 ${percentile(times, 0.5)} ms, p95 ${percentile(times, 0.95)} ms, ` +
      `worst ${percentile(times, 1)} ms\n` +
      `server CPU at rest:  ${used.toFixed(2)} s over ${idle} s with a page open\n`,
  );
} finally {
  run("server", "stop");
  rmSync(home, { recursive: true, force: true });
}
