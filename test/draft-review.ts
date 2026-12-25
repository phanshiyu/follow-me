/** A real review of a small branch, with its detached server and pages following it. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadDiff } from "../src/git.ts";
import type { Diff, DraftFrame, DraftState } from "../src/types.ts";
import { makeTempRepo, type TempRepo } from "./temp-repo.ts";

const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));

type Files = Readonly<Record<string, string | Uint8Array | null>>;

export type Page = {
  /** The first draft change from here on that `wanted` accepts; fails after a few seconds. */
  next(wanted?: (frame: DraftFrame) => boolean): Promise<DraftFrame>;
  /** Everything the stream has carried, as text. */
  heard(): string;
  close(): Promise<void>;
};

export type Review = {
  readonly repo: TempRepo;
  readonly url: string;
  /** The session folder, .follow-me/<branch>. */
  readonly dir: string;
  readonly home: string;
  follow(query?: string): Promise<Page>;
  state(): Promise<{ readonly draft: DraftState | null; readonly text: string }>;
  run(...args: string[]): { readonly code: number | null; readonly out: string };
  /** The review server's pid and port, from its record. */
  server(): { readonly pid: number; readonly port: number };
  /**
   * Kills the server outright and starts another on its port, as a crash and a restart would;
   * with `bin`, another follow-me's server.
   */
  crash(bin?: string): Promise<void>;
  /** The state folder the server keeps its records in. */
  readonly stateDir: string;
};

export type ReviewOptions = {
  /** The paths each commit of the plan takes, in order. */
  readonly commits?: readonly (readonly string[])[];
  /** The unit refs each commit takes, for a plan that splits a file's lines. */
  readonly units?: (diff: Diff) => readonly (readonly string[])[];
  /** What each commit of the plan says, when `commit 1` and so on will not do. */
  readonly messages?: readonly string[];
  /** Share another review's server: its FOLLOW_ME_HOME. */
  readonly state?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Review it as someone who wrote none of it. */
  readonly stranger?: boolean;
  /** Changes the tree before the base commit, or on the branch before the work commit. */
  readonly beforeBase?: (repo: TempRepo) => void;
  readonly beforeWork?: (repo: TempRepo) => void;
};

/** Opens the stream a page holds, or with another query, another follower's. */
async function follow(url: string, query: string): Promise<Page> {
  const abort = new AbortController();
  const response = await fetch(`${url}api/events/stream?since=0&${query}`, {
    signal: abort.signal,
  });
  assert.equal(response.status, 200);
  assert.ok(response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const frames: DraftFrame[] = [];
  let all = "";
  let buffer = "";
  let wake: () => void = () => {};
  const pump = async (): Promise<void> => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      const text = decoder.decode(value, { stream: true });
      all += text;
      buffer += text;
      for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
        const [event = "", data = ""] = buffer.slice(0, end).split("\n");
        buffer = buffer.slice(end + 2);
        if (event === "event: draft") frames.push(JSON.parse(data.slice("data: ".length)));
      }
      wake();
    }
  };
  const pumping = pump().catch(() => {});
  return {
    next: async (wanted = () => true) => {
      const deadline = Date.now() + 8_000;
      for (;;) {
        for (let frame = frames.shift(); frame !== undefined; frame = frames.shift()) {
          if (wanted(frame)) return frame;
        }
        assert.ok(Date.now() < deadline, `no such draft change; heard: ${all.slice(-600)}`);
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 100);
        });
      }
    },
    heard: () => all,
    close: async () => {
      abort.abort();
      await pumping;
    },
  };
}

/** Waits until the process is no more. */
async function gone(pid: number): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`pid ${pid} did not die`);
}

/** A review server of its own process on this port, as the CLI starts one. */
export function start(cwd: string, env: NodeJS.ProcessEnv, port: number, bin = BIN): void {
  const child = spawn(process.execPath, [bin, "server", "run", "--port", String(port)], {
    cwd,
    env,
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

/** A branch of one commit over `base`, planned and open on the review server. */
export async function review(
  t: Pick<TestContext, "after">,
  base: Files,
  work: Files,
  options: ReviewOptions = {},
): Promise<Review> {
  const repo = makeTempRepo();
  const home = mkdtempSync(join(tmpdir(), "follow-me-draft-"));
  const state = options.state ?? join(home, "state");
  const env = {
    ...process.env,
    HOME: home,
    FOLLOW_ME_HOME: state,
    FOLLOW_ME_IDLE_MS: "600000",
    ...options.env,
  };
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [BIN, ...args], {
      cwd: repo.dir,
      env,
      encoding: "utf8",
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const pages: Page[] = [];
  t.after(async () => {
    await Promise.all(pages.map((page) => page.close()));
    run("server", "stop");
    repo.cleanup();
    rmSync(home, { recursive: true, force: true });
  });
  options.beforeBase?.(repo);
  repo.commit("base", base);
  repo.git("checkout", "--quiet", "-b", "feat");
  options.beforeWork?.(repo);
  repo.commit("work", work);
  if (options.stranger === true) repo.git("config", "user.email", "stranger@example.com");
  run("extract", "--base", "main");
  const dir = join(repo.dir, ".follow-me", "feat");
  const diff = await loadDiff(repo.dir, "main", "feat");
  const byPath = (options.commits ?? [Object.keys(work)]).map((paths) =>
    [...diff.units.values()].filter((u) => paths.includes(u.path)).map((u) => u.id),
  );
  const commits = (options.units?.(diff) ?? byPath).map((units, i) => ({
    message: options.messages?.[i] ?? `commit ${i + 1}`,
    units,
  }));
  writeFileSync(
    join(dir, "draft.json"),
    JSON.stringify({
      schema: "follow-me/plan@1",
      base: diff.base,
      tip: diff.tip,
      commits,
      responses: [],
    }),
  );
  const opened = run("--no-open", "--wait", "0");
  const url = /review: (http\S+)/.exec(opened.out)?.[1];
  assert.ok(url, opened.out);
  return {
    repo,
    url,
    dir,
    home,
    run,
    follow: async (query = "presence=1") => {
      const page = await follow(url, query);
      pages.push(page);
      return page;
    },
    state: async () => {
      const text = await (await fetch(`${url}api/state`)).text();
      return { draft: JSON.parse(text).draft, text };
    },
    stateDir: state,
    server: () => JSON.parse(readFileSync(join(state, "server.json"), "utf8")),
    crash: async (bin) => {
      const { pid, port } = JSON.parse(readFileSync(join(state, "server.json"), "utf8"));
      process.kill(pid, "SIGKILL");
      await gone(pid);
      start(repo.dir, env, port, bin);
    },
  };
}
