// What a save costs the page on the large branch, in a real browser: how long until it shows, how
// much of the page it replaces, long tasks, layout shifts, and how fast a press answers while
// saves pour in.
// usage: node scripts/bench-page.ts <fixture-dir>   (run `npm run ui:build` first)
// Prints numbers and gates nothing; run it on a quiet machine and again on a loaded one.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import { makeBenchRepo, resetBenchRepo } from "./bench-fixture.ts";

const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));
const SINGLE = 10;
const BURST = 50;
const FORMATTED = 100;

const [dirArg] = process.argv.slice(2);
if (dirArg === undefined) throw new Error("usage: node scripts/bench-page.ts <fixture-dir>");
const dir = resolve(dirArg);
if (!existsSync(join(dir, ".git"))) makeBenchRepo(dir);

const home = mkdtempSync(join(tmpdir(), "follow-me-bench-"));
const env = {
  ...process.env,
  HOME: home,
  FOLLOW_ME_HOME: join(home, "state"),
  FOLLOW_ME_IDLE_MS: "600000",
};
const run = (...args: string[]): string =>
  spawnSync(process.execPath, [BIN, ...args], { cwd: dir, env, encoding: "utf8" }).stdout;
const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8" });

/** Changed source files with the first line each adds, which a save then edits in place. */
function targets(): { path: string; line: string }[] {
  return git("diff", "--name-only", "main", "feature")
    .split("\n")
    .filter((path) => path.endsWith(".ts"))
    .flatMap((path) => {
      const line = git("diff", "-U0", "main", "feature", "--", path)
        .split("\n")
        .find((l) => /^\+(?!\+\+).*[a-z].{8}/i.test(l))
        ?.slice(1);
      return line === undefined ? [] : [{ path, line }];
    });
}

/** Installed in the page: what the browser says of long tasks, shifts and slow presses. */
const OBSERVE = `
  window.bench = { tasks: [], shift: 0, changed: 0, presses: [] };
  // From the reader's input to the next paint, as the browser times it.
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (/^(pointer|mouse|key|click)/.test(e.name)) window.bench.presses.push(e.duration);
  }).observe({ type: "event", durationThreshold: 16 });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.bench.tasks.push(e.duration);
  }).observe({ type: "longtask" });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (!e.hadRecentInput) window.bench.shift += e.value;
  }).observe({ type: "layout-shift" });
  new MutationObserver((records) => {
    for (const r of records)
      for (const n of [...r.addedNodes, ...r.removedNodes])
        if (n.nodeType === 1) window.bench.changed += 1 + n.querySelectorAll("*").length;
  }).observe(document.querySelector("main"), { childList: true, subtree: true });
`;

type Seen = { tasks: number[]; shift: number; changed: number; presses: number[] };

async function read(page: Page): Promise<Seen> {
  const seen = await page.evaluate<string>("JSON.stringify(window.bench)");
  await page.evaluate(
    "window.bench.tasks = []; window.bench.shift = 0; window.bench.changed = 0; window.bench.presses = []",
  );
  return JSON.parse(seen);
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const most = (values: readonly number[]) => Math.round(Math.max(0, ...values));
const middle = (values: readonly number[]) =>
  Math.round([...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0);

const browser = await chromium.launch({ channel: "chrome", env: { ...env } });
try {
  resetBenchRepo(dir, env);
  git("checkout", "--quiet", "--", ".");
  const url = /review: (http\S+)/.exec(run("--no-open", "--wait", "0"))?.[1];
  if (url === undefined) throw new Error("follow-me printed no review URL");
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(url);
  await page.getByRole("heading", { name: /./ }).first().waitFor();
  await pause(3_000);
  await page.evaluate(OBSERVE);
  // Read somewhere in the middle of the branch, where a reader would be.
  await page.mouse.move(700, 450);
  await page.mouse.wheel(0, 4_000);
  await pause(1_000);
  await read(page);

  const files = targets();
  const original = new Map(files.map((f) => [f.path, readFileSync(join(dir, f.path), "utf8")]));
  const save = (at: number, marker: string) => {
    const { path, line } = files[at % files.length] ?? { path: "", line: "" };
    const text = original.get(path) ?? "";
    writeFileSync(join(dir, path), text.replace(line, `${line} // ${marker}`));
  };
  const shows = (marker: string) =>
    page.waitForFunction(`document.querySelector("main").textContent.includes("${marker}")`, null, {
      timeout: 30_000,
      polling: 10,
    });

  const latency: number[] = [];
  const changed: number[] = [];
  const tasks: number[] = [];
  let shift = 0;
  for (let i = 0; i < SINGLE; i++) {
    const marker = `single-${i}`;
    const started = performance.now();
    save(i, marker);
    await shows(marker);
    latency.push(performance.now() - started);
    await pause(400);
    const seen = await read(page);
    // The first save of a file draws its draft chip; the later ones are a line each.
    if (i > 0) changed.push(seen.changed);
    tasks.push(...seen.tasks);
    shift += seen.shift;
  }

  let pressed = 0;
  const started = performance.now();
  const saving = (async () => {
    for (let i = 0; i < BURST; i++) {
      save(i, `burst-${i}`);
      await pause(40);
    }
  })();
  for (let i = 0; i < 8; i++) {
    // Pick a row on screen, then clear it: what a reader does while the agent works.
    const at = await page.evaluate<[number, number] | null>(`(() => {
      const on = [...document.querySelectorAll("[data-rid] [data-gutter]")]
        .map((g) => g.getBoundingClientRect())
        .filter((r) => r.height > 0 && r.top > 120 && r.bottom < 860);
      const r = on[${i} % Math.max(1, on.length)];
      return r ? [r.x + r.width / 2, r.y + r.height / 2] : null;
    })()`);
    if (at !== null) {
      await page.mouse.click(at[0], at[1]);
      await page.waitForFunction(
        `document.querySelector('[aria-selected="true"]') !== null`,
        null,
        {
          polling: 5,
        },
      );
      pressed += 1;
      await page.keyboard.press("Escape");
    }
    await pause(200);
  }
  await saving;
  await shows(`burst-${BURST - 1}`);
  const burst = performance.now() - started;
  await pause(1_000);
  const seen = await read(page);
  tasks.push(...seen.tasks);
  shift += seen.shift;
  // A formatter's run: one line in each of a hundred files, all at once.
  const hundred = Math.min(FORMATTED, files.length);
  await pause(1_000);
  await read(page);
  const formatting = performance.now();
  for (let i = 0; i < hundred; i++) save(i, `formatted-${i}`);
  await page.waitForFunction(
    `(document.querySelector("main").textContent.match(/formatted-/g) ?? []).length >= ${hundred}`,
    null,
    { timeout: 60_000, polling: 50 },
  );
  const formatted = performance.now() - formatting;
  await pause(1_000);
  const format = await read(page);
  for (const [path, text] of original) writeFileSync(join(dir, path), text);

  process.stdout.write(
    `load average ${loadavg()[0]?.toFixed(1)}\n` +
      `one-line save to screen:   p50 ${middle(latency)} ms, worst ${most(latency)} ms\n` +
      `elements changed per save: most ${most(changed)}\n` +
      `${BURST} saves in a burst:        last one shown after ${Math.round(burst)} ms\n` +
      `press to paint in a burst: worst ${most(seen.presses)} ms over ${pressed} picks\n` +
      `long tasks over 50 ms:     ${tasks.filter((t) => t > 50).length}, longest ${most(tasks)} ms\n` +
      `layout shift from saves:   ${shift.toFixed(4)}\n` +
      `${hundred} files at once:          all shown after ${Math.round(formatted)} ms, ` +
      `${format.tasks.filter((t) => t > 50).length} tasks over 50 ms, longest ${most(format.tasks)} ms\n`,
  );
} finally {
  await browser.close();
  run("server", "stop");
  rmSync(home, { recursive: true, force: true });
}
