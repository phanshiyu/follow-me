// Retakes every screenshot in assets/screenshots from a sample branch, light and dark.
// usage: node scripts/screenshots.ts [--app <follow-me checkout>]   (default: this one)
// It builds that checkout's page, so run it from a branch to photograph the branch.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Page } from "playwright";

// The branch in the pictures: rate limiting for a small link shortener.
const BASE: Record<string, string> = {
  "src/config.ts": `export const config = {
  port: 8080,
};
`,
  "src/server.ts": `import { createServer } from "node:http";
import { config } from "./config.ts";
import { redirect } from "./links.ts";

export const server = createServer((req, res) => {
  redirect(req, res);
});

server.listen(config.port);
`,
  "src/links.ts": `import type { IncomingMessage, ServerResponse } from "node:http";

const links = new Map([["docs", "https://example.com/docs"]]);

export function redirect(req: IncomingMessage, res: ServerResponse): void {
  const target = links.get((req.url ?? "").slice(1));
  res.writeHead(target ? 302 : 404, target ? { location: target } : {});
  res.end();
}
`,
};

const FEATURE: Record<string, string> = {
  "src/config.ts": `export const config = {
  port: 8080,
  limit: { burst: 20, perSecond: 5 },
};
`,
  "src/server.ts": `import { createServer } from "node:http";
import { config } from "./config.ts";
import { createLimiter } from "./limiter.ts";
import { redirect } from "./links.ts";

const take = createLimiter(config.limit);

export const server = createServer((req, res) => {
  const verdict = take(req.socket.remoteAddress ?? "", Date.now());
  if (!verdict.ok) {
    res.writeHead(429, { "retry-after": String(verdict.retryAfter) });
    res.end();
    return;
  }
  redirect(req, res);
});

server.listen(config.port);
`,
  "src/limiter.ts": `export type Limit = { burst: number; perSecond: number };
export type Verdict = { ok: true } | { ok: false; retryAfter: number };

type Bucket = { tokens: number; seen: number };

export function createLimiter(limit: Limit) {
  const buckets = new Map<string, Bucket>();
  return function take(caller: string, now: number): Verdict {
    const bucket = buckets.get(caller) ?? { tokens: limit.burst, seen: now };
    buckets.set(caller, bucket);
    refill(bucket, limit, now);
    if (bucket.tokens < 1) return refused(bucket, limit);
    bucket.tokens -= 1;
    return { ok: true };
  };
}

function refill(bucket: Bucket, limit: Limit, now: number): void {
  const earned = ((now - bucket.seen) / 1000) * limit.perSecond;
  bucket.tokens = Math.min(limit.burst, bucket.tokens + earned);
  bucket.seen = now;
}

function refused(bucket: Bucket, limit: Limit): Verdict {
  const wait = (1 - bucket.tokens) / limit.perSecond;
  return { ok: false, retryAfter: Math.ceil(wait) };
}
`,
  "test/limiter.test.ts": `import assert from "node:assert/strict";
import { test } from "node:test";
import { createLimiter } from "../src/limiter.ts";

test("a burst is allowed, then the caller waits", () => {
  const take = createLimiter({ burst: 2, perSecond: 1 });
  assert.equal(take("a", 0).ok, true);
  assert.equal(take("a", 0).ok, true);
  assert.equal(take("a", 0).ok, false);
});

test("an hour of quiet earns one burst, not thousands", () => {
  const take = createLimiter({ burst: 1, perSecond: 1 });
  take("a", 0);
  assert.equal(take("a", 3_600_000).ok, true);
  assert.equal(take("a", 3_600_000).ok, false);
});
`,
};

/** The plan an agent would write. A new file's change indices are its line numbers, from 0. */
function plan(unit: (path: string) => string) {
  const limiter = unit("src/limiter.ts");
  return [
    {
      section: "story",
      message:
        "Turn a caller away before doing any work\n\nThe check sits in front of the redirect, so a refused request costs a map lookup and nothing else.",
      diagram:
        "flowchart LR\n  request --> take{token left?}\n  take -- yes --> redirect\n  take -- no --> refuse[429 with retry-after]",
      units: [unit("src/server.ts")],
    },
    {
      section: "steps",
      message:
        "Keep a bucket of tokens for each caller\n\nA bucket allows a short burst and still holds the average rate, which a fixed window can't do at its edges.",
      units: [`${limiter}:0-16`],
    },
    {
      section: "details",
      message:
        "Refill from elapsed time, up to the burst\n\nNo timer to run or clean up: the bucket catches up when its caller comes back.",
      units: [`${limiter}:17-22`],
    },
    {
      section: "details",
      message:
        "Say when to come back\n\nRounded up, so a client that obeys it is not refused again.",
      units: [`${limiter}:23-26`, unit("test/limiter.test.ts")],
    },
    {
      section: "wiring",
      message: "Default to 20 requests, then 5 a second\n\nA guess to start from.",
      units: [unit("src/config.ts")],
    },
  ];
}

const root = resolve(import.meta.dirname, "..");
const [flag, given] = process.argv.slice(2);
const app = flag === "--app" && given !== undefined ? resolve(given) : root;
const out = join(root, "assets", "screenshots");

const work = mkdtempSync(join(tmpdir(), "follow-me-shots-"));
const repo = join(work, "links");
// Its own HOME and state: no real skill folder, git config or review server is touched.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("CLAUDE"))),
  HOME: join(work, "home"),
  FOLLOW_ME_HOME: join(work, "state"),
  GIT_CONFIG_NOSYSTEM: "1",
};

function run(command: string, args: readonly string[], cwd = repo): string {
  return execFileSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 120_000,
  });
}
const git = (...args: string[]) => run("git", args);
const followMe = (...args: string[]) =>
  run(process.execPath, [join(app, "bin", "follow-me.ts"), ...args]);

function write(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
}

function commit(message: string, files: Record<string, string>): void {
  write(files);
  git("add", "-A");
  git("commit", "-qm", message);
}

function only(files: Record<string, string>, ...paths: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([path]) => paths.includes(path)));
}

type Staged = {
  url: string;
  unit: (path: string) => string;
  /** The change index of the added line that holds \`text\`, as prompt.md numbers it. */
  row: (text: string) => number;
};

/** Builds the repo, applies the plan and serves the review. */
function stage(): Staged {
  mkdirSync(env.HOME, { recursive: true });
  mkdirSync(repo, { recursive: true });
  git("init", "-qb", "main");
  git("config", "user.name", "Sam");
  git("config", "user.email", "sam@example.com");
  commit("Redirect short links", BASE);
  git("switch", "-qc", "rate-limit");
  commit("wip limiter", only(FEATURE, "src/limiter.ts", "src/config.ts"));
  commit("hook it up", only(FEATURE, "src/server.ts"));
  commit("fix tests", only(FEATURE, "test/limiter.test.ts"));

  followMe("extract", "--base", "main");
  const prompt = followMe("prompt");
  const row = (text: string) => {
    const at = prompt.split("\n").find((line) => line.includes("]+ ") && line.includes(text));
    const index = /\[(\d+)\]/.exec(at ?? "")?.[1];
    if (index === undefined) throw new Error(`no added line holds ${text}`);
    return Number(index);
  };
  const units = new Map<string, string>();
  for (const [, path, id] of prompt.matchAll(/^### (\S+)\n\n(h_\w+)/gm)) {
    if (path !== undefined && id !== undefined) units.set(path, id);
  }
  const unit = (path: string) => {
    const id = units.get(path);
    if (id === undefined) throw new Error(`no hunk for ${path}`);
    return id;
  };
  const session = join(repo, ".follow-me", "rate-limit");
  const draft = {
    schema: "follow-me/plan@1",
    base: git("rev-parse", "main").trim(),
    tip: git("rev-parse", "rate-limit").trim(),
    commits: plan(unit),
    responses: [],
  };
  writeFileSync(join(session, "draft.json"), JSON.stringify(draft));
  followMe("apply", "--no-sign");
  const served = followMe("review", "--detach", "--no-open", "--port", "0");
  const url = /http:\/\/127\.0\.0\.1:\d+\/s\/\w+\//.exec(served)?.[0];
  if (url === undefined) throw new Error(`no review URL in: ${served}`);
  return { url, unit, row };
}

type Said = {
  commit: number;
  path: string;
  changes: number[];
  body: string;
  /** Left out, the thread stays as the agent picking it up shows it. */
  answer?: string;
  kind?: "question";
  severity?: "major" | "minor";
};

/** Posts one reviewer comment as the page would, then answers it as the agent does. */
async function say(url: string, unit: string, said: Said): Promise<void> {
  const { commit, path, changes, body, answer, ...rest } = said;
  const response = await fetch(`${url}api/comments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...rest,
      body,
      anchor: { kind: "hunk", unit, commit, changes },
      context: { commitMessage: "", path },
    }),
  });
  const made: unknown = await response.json();
  if (typeof made !== "object" || made === null || !("id" in made) || typeof made.id !== "string") {
    throw new Error(`comment refused: ${JSON.stringify(made)}`);
  }
  if (answer !== undefined) followMe("reply", made.id, "--body", answer);
}

/** Runs the sample's tests with coverage, as an agent would, and hands the result to the page. */
function cover(): void {
  const lcov = join(repo, ".follow-me", "rate-limit", "all.info");
  run(process.execPath, [
    "--test",
    "--experimental-test-coverage",
    "--test-reporter=lcov",
    `--test-reporter-destination=${lcov}`,
    "test/limiter.test.ts",
  ]);
  // Only the source files: the page has no use for coverage of the test itself.
  const records = readFileSync(lcov, "utf8").split("end_of_record\n");
  const source = records.filter((record) => /^SF:(.*\/)?src\//m.test(record));
  writeFileSync(lcov, source.map((record) => `${record}end_of_record\n`).join(""));
  followMe("coverage", lcov);
}

type Shot = { name: string; go: (page: Page) => Promise<void> };

/** Scrolls to commit n with the page's own controls, then drops the focus ring they leave. */
const toCommit = async (page: Page, n: number) => {
  await page.getByText("Begin reading").click();
  for (let i = 1; i < n; i += 1) await page.keyboard.press("j");
  await page.waitForTimeout(600);
  await page.mouse.click(1340, 600);
};

const SHOTS: readonly Shot[] = [
  { name: "review", go: (page) => toCommit(page, 3) },
  { name: "drawing", go: (page) => toCommit(page, 1) },
  {
    name: "submit",
    go: async (page) => {
      await page
        .getByRole("banner")
        .getByRole("button", { name: /^Submit/ })
        .click();
      await page.getByRole("dialog").waitFor();
    },
  },
];

async function capture(url: string): Promise<void> {
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const scheme of ["light", "dark"] as const) {
      for (const shot of SHOTS) {
        const context = await browser.newContext({
          viewport: { width: 1360, height: 850 },
          deviceScaleFactor: 1.5,
          colorScheme: scheme,
          reducedMotion: "reduce",
        });
        const page = await context.newPage();
        await page.goto(url);
        await page.getByRole("main").waitFor();
        await page.locator("[data-row]").first().waitFor();
        await page
          .getByRole("button", { name: /^Enlarge/ })
          .first()
          .waitFor();
        await page.evaluate("document.fonts.ready");
        await shot.go(page);
        // Scrolling, margin layout and highlighting settle within this.
        await page.waitForTimeout(1200);
        await page.screenshot({ path: join(out, `${shot.name}-${scheme}.png`) });
        process.stdout.write(`assets/screenshots/${shot.name}-${scheme}.png\n`);
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}

let listener: ReturnType<typeof spawn> | undefined;
try {
  run("npm", ["run", "--silent", "ui:build"], app);
  const { url, unit, row } = stage();
  cover();
  await say(url, unit("src/limiter.ts"), {
    commit: 2,
    path: "src/limiter.ts",
    changes: [row("bucket.tokens = Math.min")],
    kind: "question",
    body: "What happens after a caller has been quiet for an hour?",
    answer:
      "They get one full burst and no more: `src/limiter.ts:20` caps the refill at `burst`. The second test covers it.",
  });
  await say(url, unit("src/server.ts"), {
    commit: 0,
    path: "src/server.ts",
    changes: [row("req.socket.remoteAddress")],
    severity: "major",
    body: "Key this on the API key. Behind our proxy every caller has the same address.",
    answer: "Agreed. I'll key on `x-api-key` and fall back to the address.",
  });
  await say(url, unit("src/limiter.ts"), {
    commit: 2,
    path: "src/limiter.ts",
    changes: [row("const earned")],
    severity: "minor",
    body: "Clocks can step backwards. Don't let a bucket go negative.",
  });
  // The agent hears the last comment and listens again, so the page shows both.
  followMe("--wait", "0");
  listener = spawn(process.execPath, [join(app, "bin", "follow-me.ts"), "wait"], {
    cwd: repo,
    env,
    stdio: "ignore",
  });
  await capture(url);
} finally {
  listener?.kill();
  try {
    followMe("server", "stop");
  } catch {
    // It never started, so there is nothing to stop.
  }
  rmSync(work, { recursive: true, force: true });
}
