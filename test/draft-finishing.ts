/** What the finish tests share: a review of two commits, asking for a finish, and reading git. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { DraftState, FinishRequest, FinishStatus } from "../src/types.ts";
import { type Page, type Review, type ReviewOptions, review } from "./draft-review.ts";

export const base = { "a.ts": "export const a = 0;\n", "b.ts": "export const b = 0;\n" };
export const tip = {
  "a.ts": "export const a = 0;\nexport const one = 1;\n",
  "b.ts": "export const b = 0;\nexport const two = 2;\n",
};
const plan = { commits: [["a.ts"], ["b.ts"]] };

export const fixedA = "export const a = 0;\nexport const one = 11;\n";
export const fixedB = "export const b = 0;\nexport const two = 22;\n";

export type Open = { readonly r: Review; readonly page: Page };

export async function open(t: TestContext, options: ReviewOptions = {}): Promise<Open> {
  const r = await review(t, base, tip, { ...plan, ...options });
  return { r, page: await r.follow() };
}

/** The draft once it holds these paths, drafted or only named. */
export async function drafted(r: Review, paths: readonly string[]): Promise<DraftState> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { draft } = await r.state();
    const held = [...(draft?.files ?? []), ...(draft?.names ?? [])].map((f) => String(f.path));
    if (draft !== null && paths.every((path) => held.includes(path))) return draft;
    assert.ok(Date.now() < deadline, `the draft holds ${held.join(", ") || "nothing"}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export async function post(r: Review, path: string, body: unknown): Promise<Response> {
  return fetch(`${r.url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export const finishStatus = async (r: Review): Promise<FinishStatus | null> =>
  JSON.parse((await r.state()).text).finish;

/** How the finish under way ends. */
export async function ended(r: Review): Promise<FinishStatus> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const status = await finishStatus(r);
    if (status !== null && status.state !== "working") return status;
    assert.ok(Date.now() < deadline, "the finish did not end");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Presses Commit and returns at once. */
export async function press(
  r: Review,
  draft: DraftState,
  choice: Partial<FinishRequest> = {},
): Promise<void> {
  const asked = await post(r, "api/finish", {
    content: draft.content,
    include: [],
    leaveOut: [],
    loose: null,
    ...choice,
  });
  assert.equal(asked.status, 202, await asked.text());
}

/** Asks for the finish and waits for how it ended. */
export async function finish(
  r: Review,
  draft: DraftState,
  choice: Partial<FinishRequest> = {},
): Promise<FinishStatus> {
  await press(r, draft, choice);
  return ended(r);
}

/** Waits for the finish to say it is at this step. */
export async function reached(r: Review, step: RegExp): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const status = await finishStatus(r);
    if (status?.state === "working" && step.test(status.step)) return;
    assert.ok(status === null || status.state === "working", `ended early: ${reason(status)}`);
    assert.ok(Date.now() < deadline, `never reached ${step}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export const reason = (status: FinishStatus | null): string =>
  status?.state === "failed" ? status.reason : `ended ${status?.state}`;

export const head = (r: Review, ref = "feat") => r.repo.git("rev-parse", ref).trim();

/** Every entry of the index, stage and all. */
export const index = (r: Review) => r.repo.git("ls-files", "--stage", "--", ".", ":!.follow-me");

export const subjects = (r: Review, range: string) =>
  r.repo.git("log", "--reverse", "--format=%s", range).trim().split("\n");

export const show = (r: Review, rev: string): string | null => {
  try {
    return execFileSync("git", ["show", rev], { cwd: r.repo.dir, stdio: "pipe" }).toString();
  } catch {
    return null;
  }
};

/** Each split commit's content of the paths, oldest first. */
export const written = (r: Review, ...paths: string[]) =>
  r.repo
    .git("rev-list", "--reverse", "main..feat-split")
    .trim()
    .split("\n")
    .map((sha) => paths.map((path) => show(r, `${sha}:${path}`)));

export const split = (r: Review) => show(r, "refs/heads/feat-split:a.ts");

export const hook = (r: Review, name: string, script: string): void => {
  const at = join(r.repo.dir, ".git", "hooks", name);
  writeFileSync(at, `#!/bin/sh\n${script}\n`);
  chmodSync(at, 0o755);
};
