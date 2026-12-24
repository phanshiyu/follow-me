// Times the review page of the large branch in Chrome: a press to its paint, long tasks while
// reading and scrolling, layout shifts, elements and heap, and where a jump lands.
// usage: node scripts/bench-page.ts <fixture-dir> [runs]   (after `npm run ui:build`)
// Prints numbers and gates nothing; run it on a quiet machine and again on a loaded one.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { makeBenchRepo, resetBenchRepo } from "./bench-fixture.ts";

const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));

/** Runs in the page before its scripts: collects what Chrome reports about slow work. */
const OBSERVE = `
  window.bench = { events: [], tasks: [], shifts: [] };
  const watch = (type, into, extra) =>
    new PerformanceObserver((list) => into(list.getEntries())).observe({ type, ...extra });
  watch("event", (all) => bench.events.push(...all.filter((e) => e.interactionId > 0).map((e) => e.duration)), { durationThreshold: 16 });
  watch("longtask", (all) => bench.tasks.push(...all.map((e) => e.duration)), {});
  watch("layout-shift", (all) => bench.shifts.push(...all.filter((e) => !e.hadRecentInput).map((e) => e.value)), {});
`;

type Seen = { readonly press: number; readonly task: number; readonly shift: number };

/** Waits until the page has painted what the last input did and been idle for a moment. */
async function quiet(page: Page): Promise<void> {
  await page.evaluate(
    `new Promise((done) => requestAnimationFrame(() => requestIdleCallback(() => setTimeout(done, 250), { timeout: 5000 })))`,
  );
}

/** The slowest press, the longest task and the layout shift while `act` ran. */
async function during(page: Page, act: () => Promise<unknown>): Promise<Seen> {
  await quiet(page);
  await page.evaluate("bench.events.length = bench.tasks.length = bench.shifts.length = 0");
  await act();
  await quiet(page);
  return page.evaluate<Seen>(`({
    press: Math.max(0, ...bench.events),
    task: Math.max(0, ...bench.tasks),
    shift: bench.shifts.reduce((a, b) => a + b, 0),
  })`);
}

/** How far below the sticky chrome the top of a commit's section sits. */
function landed(page: Page, commit: number): Promise<number> {
  return page.evaluate<number>(`(() => {
    const chrome = document.querySelector("[data-chrome]").getBoundingClientRect().height;
    return Math.round(document.getElementById("commit-${commit}").getBoundingClientRect().top - chrome);
  })()`);
}

type Run = Record<string, number>;

async function measure(browser: Browser, url: string): Promise<Run> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    await context.addInitScript(OBSERVE);
    const page = await context.newPage();
    const started = performance.now();
    await page.goto(url, { timeout: 180_000 });
    await page.locator("#commit-50").waitFor({ state: "attached", timeout: 180_000 });
    await quiet(page);
    const out: Run = { "load: page ready": performance.now() - started };
    out["load: longest task"] = await page.evaluate<number>("Math.max(0, ...bench.tasks)");
    const count = () => page.evaluate<number>("document.getElementsByTagName('*').length");
    out["elements"] = await count();
    const cdp = await context.newCDPSession(page);
    await cdp.send("HeapProfiler.collectGarbage");
    out["heap MB"] = (await cdp.send("Runtime.getHeapUsage")).usedSize / 1e6;

    const press = async (name: string, act: () => Promise<unknown>) => {
      const seen = await during(page, act);
      out[`${name}: press to paint`] = seen.press;
      out[`${name}: longest task`] = seen.task;
    };
    const rows = page.locator("#commit-1 [role=option] [data-gutter]");
    await rows.nth(3).scrollIntoViewIfNeeded();
    await press("pick a line", () => rows.nth(3).click());
    await press("open a comment box", () =>
      page.getByRole("button", { name: "Flag", exact: true }).click(),
    );
    await press("close it", () => page.keyboard.press("Escape"));
    await press("tick Read", () =>
      page.locator("#commit-1 [data-running-head]").getByText("Read", { exact: true }).click(),
    );

    // Jumps, to a commit near and then far, and where each lands.
    await press("jump to the next commit", () => page.keyboard.press("j"));
    await press("jump far", async () => {
      await page
        .locator("[data-index] button, nav button")
        .filter({ hasText: "step 40 " })
        .first()
        .click();
    });
    await page.waitForTimeout(900);
    out["jump far: lands off by px"] = Math.abs(await landed(page, 40));
    await press("jump back", async () => {
      await page
        .locator("[data-index] button, nav button")
        .filter({ hasText: "step 7 " })
        .first()
        .click();
    });
    await page.waitForTimeout(900);
    out["jump back: lands off by px"] = Math.abs(await landed(page, 7));

    // Reading: forty wheel steps down from where the jump landed.
    await page.mouse.move(640, 450);
    const scrolled = await during(page, async () => {
      for (let i = 0; i < 40; i++) {
        await page.mouse.wheel(0, 700);
        await page.waitForTimeout(60);
      }
    });
    out["scroll: longest task"] = scrolled.task;
    out["scroll: layout shift (CLS)"] = scrolled.shift;

    // Back up into commits no one has seen, from a jump past them: the far end of skipping what
    // is off screen. A row in view should move by exactly the wheel step, never more.
    await page
      .locator("[data-index] button, nav button")
      .filter({ hasText: "step 30 " })
      .first()
      .click();
    await page.waitForTimeout(900);
    await page.mouse.move(640, 450);
    let jumped = 0;
    const upward = await during(page, async () => {
      const top = () => page.evaluate<number>("bench.row.getBoundingClientRect().top");
      for (let i = 0; i < 40; i++) {
        await page.evaluate("void (bench.row = document.elementFromPoint(640, 450))");
        const at = await page.evaluate<number>("scrollY");
        const before = await top();
        await page.mouse.wheel(0, -300);
        await page.waitForFunction(`scrollY !== ${at}`);
        await page.waitForTimeout(120);
        jumped = Math.max(jumped, Math.abs((await top()) - before - 300));
      }
    });
    out["scroll up: longest task"] = upward.task;
    out["scroll up: worst jump px"] = jumped;

    // The browser's own find reaches a row far down the page.
    out["find reaches commit 50"] = await page.evaluate<number>(
      `(window.getSelection().removeAllRanges(), window.find("total_199_6", false, false, true) ? 1 : 0)`,
    );
    out["elements after reading"] = await count();
    return out;
  } finally {
    await context.close();
  }
}

function median(values: readonly number[]): number {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

const [dirArg, runsArg] = process.argv.slice(2);
if (dirArg === undefined) throw new Error("usage: node scripts/bench-page.ts <fixture-dir> [runs]");
const dir = resolve(dirArg);
if (!existsSync(join(dir, ".git"))) makeBenchRepo(dir);
const home = mkdtempSync(join(tmpdir(), "follow-me-bench-"));
const env = { ...process.env, HOME: home, FOLLOW_ME_HOME: join(home, "state") };
// Playwright must still find Chrome, which it looks for outside HOME on macOS.
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  resetBenchRepo(dir, env);
  const opened = spawnSync(process.execPath, [BIN, "--no-open", "--wait", "0"], {
    cwd: dir,
    env,
    encoding: "utf8",
  });
  const url = /follow-me (?:code )?review: (http:\/\/\S+)/.exec(opened.stdout)?.[1];
  if (url === undefined) throw new Error(`no review URL:\n${opened.stdout}${opened.stderr}`);
  const runs: Run[] = [];
  for (let i = 0; i < Number(runsArg ?? 3); i++) runs.push(await measure(browser, url));
  const lines = Object.keys(runs[0] ?? {}).map((name) => {
    const value = median(runs.map((r) => r[name] ?? 0));
    return `${name.padEnd(36)} ${name.includes("CLS") ? value.toFixed(3) : Math.round(value)}`;
  });
  process.stdout.write(
    `load average ${loadavg()[0]?.toFixed(1)}, ${runs.length} runs, medians (ms unless named)\n${lines.join("\n")}\n`,
  );
} finally {
  await browser.close();
  try {
    const record: unknown = JSON.parse(readFileSync(join(home, "state", "server.json"), "utf8"));
    if (typeof record === "object" && record !== null && "pid" in record) {
      if (typeof record.pid === "number") process.kill(record.pid);
    }
  } catch {
    // No server ran.
  }
  rmSync(home, { recursive: true, force: true });
}
