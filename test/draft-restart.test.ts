/** A review server that dies and comes back: what was open stays open, and as it was. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  constants,
  cpSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Review, review, start } from "./draft-review.ts";

const work = { base: { "a.js": "a\nb\n" }, tip: { "a.js": "a\nX\nY\nb\n" } };

/** X goes to the first commit and Y to the second, so a line between them could be either's. */
const split = {
  units: (diff: { readonly units: ReadonlyMap<string, unknown> }) => {
    const [unit] = diff.units.keys();
    return [[`${unit}:0`], [`${unit}:1`]];
  },
};

async function comment(r: Review, body: string): Promise<void> {
  const posted = await fetch(`${r.url}api/comments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      anchor: { kind: "plan" },
      context: { commitMessage: "", path: null },
      body,
    }),
  });
  assert.equal(posted.status, 201);
}

/** Every status the session answers with until it answers 200. */
async function statuses(url: string): Promise<number[]> {
  const seen: number[] = [];
  const deadline = Date.now() + 10_000;
  while (seen.at(-1) !== 200) {
    assert.ok(Date.now() < deadline, `the session did not come back: ${seen.slice(-5)}`);
    try {
      seen.push((await fetch(`${url}api/state`)).status);
    } catch {
      // Nothing is listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return seen;
}

test("two open reviews come back after the server is killed, never as ended", async (t) => {
  const first = await review(t, work.base, work.tip);
  const second = await review(t, work.base, work.tip, { state: first.stateDir });
  await comment(first, "on the first");
  await comment(second, "on the second");
  await first.crash();
  for (const [r, body] of [
    [first, "on the first"],
    [second, "on the second"],
  ] as const) {
    const seen = await statuses(r.url);
    assert.ok(!seen.includes(404), `${seen}`);
    assert.ok((await r.state()).text.includes(body));
  }
});

test("a line of the draft keeps its commit across a restart", async (t) => {
  const r = await review(t, work.base, work.tip, split);
  const before = await r.follow();
  // Y rewritten: the new line takes Y's place, in the second commit.
  r.repo.write("a.js", "a\nX\nzzzzzz\nb\n");
  const rewritten = await before.next((f) => f.files.length > 0);
  const commitOf = (frame: typeof rewritten, text: string): number | undefined => {
    const [file] = frame.files;
    return file?.refs.find(({ ref }) => {
      const unit = file.units.find((u) => u.id === ref.unit);
      const taken = ref.select.kind === "lines" ? ref.select.changes : [];
      return unit?.body.some((l) => l.op === "+" && l.text === text && taken.includes(l.change));
    })?.commit;
  };
  assert.equal(commitOf(rewritten, "zzzzzz\n"), 1);
  await r.crash();
  await statuses(r.url);
  const after = await r.follow();
  // Y comes back under it. Placed from scratch the line would sit between X and Y, and go to X's.
  r.repo.write("a.js", "a\nX\nzzzzzz\nY\nb\n");
  const both = await after.next((f) => commitOf(f, "Y\n") !== undefined);
  assert.equal(commitOf(both, "zzzzzz\n"), 1);
});

test("a review that cannot be reopened yet says so, and is not ended", async (t) => {
  const r = await review(t, work.base, work.tip);
  const { pid } = r.server();
  process.kill(pid, "SIGSTOP");
  // Another live process takes the session's lock while the server cannot act.
  const lock = JSON.parse(readFileSync(join(r.dir, "lock"), "utf8"));
  writeFileSync(join(r.dir, "lock"), `${JSON.stringify({ ...lock, pid: process.pid })}\n`);
  process.kill(pid, "SIGCONT");
  await r.crash();
  const deadline = Date.now() + 8_000;
  let answered = "";
  while (!answered.includes("is busy") && Date.now() < deadline) {
    const response = await fetch(`${r.url}api/state`).catch(() => null);
    if (response !== null) {
      assert.equal(response.status, 503);
      answered = await response.text();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.match(answered, /"state":"starting".*is busy/);
  const page = await fetch(r.url);
  assert.equal(page.status, 503);
  assert.match(await page.text(), /starting again/);
});

test("a server stopped on purpose forgets what was open", async (t) => {
  const r = await review(t, work.base, work.tip);
  const { port } = r.server();
  assert.equal(r.run("server", "stop").code, 0);
  const env = { ...process.env, HOME: r.home, FOLLOW_ME_HOME: r.stateDir };
  start(r.repo.dir, { ...env, FOLLOW_ME_IDLE_MS: "600000" }, port);
  const deadline = Date.now() + 8_000;
  let status = 0;
  while (status === 0 && Date.now() < deadline) {
    status = await fetch(`${r.url}api/state`).then(
      (response) => response.status,
      () => 0,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(status, 404);
});

/** Waits for a server to answer on the port, which a new one takes a while to on a busy machine. */
async function listening(port: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  const answers = () =>
    fetch(`http://127.0.0.1:${port}/api/health`).then(
      (response) => response.ok,
      () => false,
    );
  while (!(await answers())) {
    assert.ok(Date.now() < deadline, "no server came up");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("the list of open reviews waits for the ones being brought back", async (t) => {
  // Registered first so it runs first: a server cannot stop while its git waits on the pipe.
  let release = () => {};
  t.after(() => release());
  const r = await review(t, work.base, work.tip);
  const { port } = r.server();
  // git stops at a pipe its config includes, so the review cannot be reopened until it is let go.
  const config = join(r.repo.dir, ".git", "config");
  const before = readFileSync(config, "utf8");
  const pipe = join(r.home, "pipe");
  execFileSync("mkfifo", [pipe]);
  writeFileSync(config, `${before}[include]\n\tpath = ${pipe}\n`);
  release = () => {
    release = () => {};
    writeFileSync(config, before);
    try {
      closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // No git is waiting on it.
    }
    rmSync(pipe, { force: true });
  };
  await r.crash();
  await listening(port);
  let answer: unknown = null;
  const asked = fetch(`http://127.0.0.1:${port}/api/sessions`).then(async (response) => {
    answer = await response.json();
  });
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(answer, null, "answered while still bringing the review back");
  release();
  await asked;
  assert.match(JSON.stringify(answer), /"branch":"feat"/);
});

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** This follow-me under another version number, as an install from another day would be. */
function follower(into: string, version: string): string {
  const at = join(into, version);
  mkdirSync(at, { recursive: true });
  for (const part of ["src", "bin"]) cpSync(join(ROOT, part), join(at, part), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  writeFileSync(join(at, "package.json"), JSON.stringify({ ...manifest, version }));
  return join(at, "bin", "follow-me.ts");
}

/** follow-me as the agent runs it next, without holding up this process's requests. */
function again(r: Review): Promise<number | null> {
  const env = { ...process.env, HOME: r.home, FOLLOW_ME_HOME: r.stateDir };
  const child = spawn(
    process.execPath,
    [join(ROOT, "bin", "follow-me.ts"), "--no-open", "--wait", "0"],
    { cwd: r.repo.dir, env: { ...env, FOLLOW_ME_IDLE_MS: "600000" }, stdio: "ignore" },
  );
  return new Promise((resolve) => child.on("exit", resolve));
}

test("an older server is replaced, a newer one kept, and no review reads as ended", async (t) => {
  const r = await review(t, work.base, work.tip);
  await comment(r, "kept over the upgrade");
  const health = async () => {
    const response = await fetch(`http://127.0.0.1:${r.server().port}/api/health`);
    return JSON.parse(await response.text());
  };
  const current = (await health()).version;

  await r.crash(follower(r.home, "999.0.0"));
  await statuses(r.url);
  const newer = await health();
  await again(r);
  assert.deepEqual(await health(), newer);

  await r.crash(follower(r.home, "0.0.1"));
  await statuses(r.url);
  assert.equal((await health()).version, "0.0.1");
  const seen: number[] = [];
  let over = false;
  const running = again(r).then(() => {
    over = true;
  });
  while (!over) {
    const status = await fetch(`${r.url}api/state`).then(
      (response) => response.status,
      () => 0,
    );
    seen.push(status);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await running;
  await statuses(r.url);
  assert.ok(!seen.includes(404), `${seen}`);
  assert.equal((await health()).version, current);
  assert.ok((await r.state()).text.includes("kept over the upgrade"));
});
