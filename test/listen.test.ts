import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as nodeTest, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadDiff } from "../src/git.ts";
import { listSessions } from "../src/host.ts";
import { shellWord, takeNews } from "../src/listen.ts";
import { makeFixtureRepo } from "./fixture-repo.ts";

const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));
const AGENT = "agent-aaaaaaaa-0001";
/** Every test ends by itself, so a safeguard that goes missing fails the run and never hangs it. */
const test = (name: string, fn: (t: TestContext) => Promise<void>) =>
  nodeTest(name, { timeout: 120_000 }, fn);

/** The commands an agent is told to run for the review of `branch` in the repo at `root`. */
const listen = (root: string, branch = "feature") =>
  `cd ${root} && follow-me wait --branch ${branch}`;
const start = (root: string, branch = "feature") =>
  `start \`${listen(root, branch)}\` in the background, timeout 7200000`;
const newsOf = (root: string) =>
  `follow-me: news on the page: run \`cd ${root} && follow-me --branch feature\`, then \`follow-me wait --branch feature\` in the background again\n`;
const quietOf = (root: string) =>
  `follow-me: nothing new yet: start \`${listen(root)}\` in the background again\n`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The environment of a command run by Claude Code, or by any other harness with no agent id. */
function envOf(home: string, agent: string | null): Record<string, string | undefined> {
  return {
    ...process.env,
    HOME: home,
    FOLLOW_ME_HOME: home,
    // Each test stops its server itself; a short idle time would race a slow first registration.
    FOLLOW_ME_IDLE_MS: "60000",
    CLAUDECODE: agent === null ? "" : "1",
    CLAUDE_CODE_SESSION_ID: agent ?? "",
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "",
    CLAUDE_PID: String(process.pid),
    // How long a launch waits for its checks before it says they are still running.
    FOLLOW_ME_CHECKS_GRACE_MS: "1500",
  };
}

/**
 * The fixture's branch, open on a detached review server, as the agent's first call leaves it.
 * `launch` is that call's arguments; the reviewer's by default.
 */
async function reviewing(
  t: TestContext,
  launch: readonly string[] = ["--no-open", "--reviewer"],
  /** Cuts a function in half, so the first commit of the plan does not parse though the tip does. */
  halved = false,
  /** How long the launch waits for its checks. */
  graceMs = 1500,
) {
  const home = mkdtempSync(join(tmpdir(), "follow-me-listen-"));
  const repo = makeFixtureRepo();
  const serverPid = (): number => {
    const record = JSON.parse(readFileSync(join(home, "server.json"), "utf8"));
    return record.pid;
  };
  t.after(() => {
    spawnSync(BIN, ["server", "stop"], { cwd: repo.dir, env: envOf(home, null) });
    repo.cleanup();
    rmSync(home, { recursive: true, force: true });
  });

  const call = (args: readonly string[], agent: string | null = AGENT, input?: string) => {
    const r = spawnSync(BIN, args, {
      cwd: repo.dir,
      encoding: "utf8",
      env: { ...envOf(home, agent), FOLLOW_ME_CHECKS_GRACE_MS: String(graceMs) },
      timeout: 60_000,
      ...(input === undefined ? {} : { input }),
    });
    assert.equal(r.status, 0, r.stderr);
    return { out: r.stdout, err: r.stderr };
  };
  const run = (args: readonly string[], agent: string | null = AGENT, input?: string) =>
    call(args, agent, input).out;
  const begin = (args: readonly string[], agent: string | null = AGENT) => {
    const child = spawn(BIN, args, { cwd: repo.dir, env: envOf(home, agent) });
    t.after(() => child.kill("SIGKILL"));
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
    });
    const done = once(child, "exit", { signal: AbortSignal.timeout(90_000) }).then(() => out);
    return { child, done, out: () => out };
  };

  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo.dir, encoding: "utf8" });
  // Writing a split needs an author, and the suite's HOME has no git settings.
  git("config", "user.name", "fixture");
  git("config", "user.email", "fixture@example.com");
  run(["extract"]);
  const diff = await loadDiff(repo.dir, "main", "feature");
  const guard = [...diff.units.values()].find((u) => u.path === "src/guard.js")?.id;
  assert.ok(guard);
  const others = [...diff.units.keys()].filter((id) => id !== guard);
  const commits = halved
    ? [
        { message: "feat: open assertNumber", units: [`${guard}:0-1`] },
        { message: "feat: close it and the rest", units: [guard, ...others] },
      ]
    : [{ message: "feat: everything", units: [...diff.units.keys()] }];
  writeFileSync(
    join(repo.dir, ".follow-me", "feature", "draft.json"),
    JSON.stringify({ schema: "follow-me/plan@1", base: repo.base, tip: repo.branch, commits }),
  );
  const opened = run(launch);
  const url = /^follow-me review: (\S+)$/m.exec(opened)?.[1];
  assert.ok(url, opened);
  const dir = join(repo.dir, ".follow-me", "feature");

  const state = async () => JSON.parse(await (await fetch(new URL("api/state", url))).text());
  const post = async (body: string): Promise<string> => {
    const res = await fetch(new URL("api/comments", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        anchor: { kind: "plan" },
        context: { commitMessage: "", path: null },
        body,
        kind: "question",
      }),
    });
    return JSON.parse(await res.text()).id;
  };
  /** Whether this process has recorded itself as a listener. */
  const registered = (pid: number | undefined): boolean => {
    const agents = join(home, "agents");
    return (
      existsSync(agents) &&
      readdirSync(agents).some(
        (f) => f.endsWith(".pid") && readFileSync(join(agents, f), "utf8") === `${pid}\n`,
      )
    );
  };
  /**
   * Starts a listener and waits until it is up. The page alone would not tell: it goes on showing
   * "listening" for a moment after the listener before it has gone.
   */
  const listener = async (args: readonly string[] = ["wait"]) => {
    const waiting = begin(args);
    const deadline = Date.now() + 30_000;
    while (!registered(waiting.child.pid) || !(await state()).agent.listening) {
      assert.ok(Date.now() < deadline, `the listener never attached: ${waiting.out()}`);
      await sleep(50);
    }
    // Attached is one poll in; give it the moment to reach the long one.
    await sleep(100);
    return waiting;
  };
  const cursor = () => readFileSync(join(dir, "cursor.json"), "utf8");
  /** Runs the Stop hook as Claude Code does, with the tasks it says are still running. */
  const stop = (commands: readonly string[] = [], more: object = {}, agent: string = AGENT) =>
    run(
      ["hook"],
      agent,
      JSON.stringify({
        hook_event_name: "Stop",
        session_id: agent,
        stop_hook_active: false,
        background_tasks: commands.map((command) => ({
          type: "shell",
          status: "running",
          command,
        })),
        ...more,
      }),
    );
  const root = realpathSync(repo.dir);
  const rest = { home, call, run, start: begin, listener, post, state, cursor, opened, url, repo };
  return { ...rest, serverPid, stop, git, root, dir };
}

/** How many times `text` holds `part`. */
const count = (text: string, part: string): number => text.split(part).length - 1;

test("a listener waits long, ends at once on news, reads nothing, and follow-me reads it once", async (t) => {
  const r = await reviewing(t);
  // Claude Code is woken by the listener, so the launch returns at once and asks for it.
  assert.ok(r.opened.endsWith(`next: ${start(r.root)}\n`), r.opened);
  assert.ok(!r.opened.includes("follow-me is interactive"));

  const waiting = await r.listener();
  const before = r.cursor();
  await sleep(1_500);
  assert.equal(waiting.out(), "");
  const posted = Date.now();
  await r.post("is this heard?");
  assert.equal(await waiting.done, newsOf(r.root));
  // Pushed, not polled: far under the 10 s settle, with room for a loaded machine.
  assert.ok(Date.now() - posted < 8_000);
  // It only looked, and the page keeps showing it while the agent wakes.
  assert.equal(r.cursor(), before);
  await sleep(3_500);
  assert.equal((await r.state()).agent.listening, true);

  const read = r.run([]);
  assert.equal(count(read, "is this heard?"), 1);
  assert.ok(read.includes(`next: first ${start(r.root)}, then answer`), read);
  assert.equal(count(r.run([]), "is this heard?"), 0);
  assert.equal(r.run(["wait", "--timeout", "1"]), quietOf(r.root));
});

test("a killed listener and a reader that dies before its output leaves lose nothing", async (t) => {
  const r = await reviewing(t);
  const waiting = await r.listener();
  waiting.child.kill("SIGKILL");
  await waiting.done;
  await r.post("posted to a dead listener");
  const before = r.cursor();

  // Its stdout is gone, so the write fails, and the cursor must not move past the comment.
  const deaf = r.start([]);
  deaf.child.stdout.destroy();
  await once(deaf.child, "exit");
  assert.equal(r.cursor(), before);

  assert.equal(count(r.run([]), "posted to a dead listener"), 1);
  assert.equal(count(r.run([]), "posted to a dead listener"), 0);
});

test("two listeners both wake and two readers at once write a comment out once", async (t) => {
  const r = await reviewing(t);
  const first = await r.listener();
  const second = r.start(["wait"]);
  await sleep(1_000);
  await r.post("for both of you");
  assert.deepEqual(await Promise.all([first.done, second.done]), [newsOf(r.root), newsOf(r.root)]);

  const readers = await Promise.all([r.start([]).done, r.start([]).done]);
  assert.equal(count(readers.join(""), "for both of you"), 1);

  // The same holds for two calls that are already waiting, as a harness without a listener runs.
  const waiting = [r.start(["--wait", "4"], null), r.start(["--wait", "4"], null)];
  await sleep(1_500);
  await r.post("and for both loops");
  const heard = await Promise.all(waiting.map((w) => w.done));
  assert.equal(count(heard.join(""), "and for both loops"), 1);
});

test("a listener restarts a server that dies and nothing is lost or repeated", async (t) => {
  const r = await reviewing(t);
  await r.post("read before the crash");
  assert.equal(count(r.run([]), "read before the crash"), 1);
  const waiting = await r.listener();
  const before = r.serverPid();
  process.kill(before, "SIGKILL");
  const deadline = Date.now() + 15_000;
  // The same port comes back, so the open page only has to reconnect.
  while (!(await r.state().catch(() => null))?.agent?.listening) {
    assert.ok(Date.now() < deadline, "the listener did not bring the server back");
    await sleep(100);
  }
  assert.notEqual(r.serverPid(), before);
  assert.equal(waiting.out(), "");

  await r.post("after the restart");
  assert.equal(await waiting.done, newsOf(r.root));
  const read = r.run([]);
  assert.equal(count(read, "after the restart"), 1);
  assert.equal(count(read, "read before the crash"), 0);
});

test("a review whose server was stopped on purpose stays stopped", async (t) => {
  const r = await reviewing(t);
  const waiting = await r.listener();
  r.run(["server", "stop"]);
  assert.equal(
    await waiting.done,
    "follow-me: the review server was stopped: nothing to listen for. Ask the user before reopening it\n",
  );
});

test("the page hears that a comment was picked up as it arrives, before any model turn", async (t) => {
  const r = await reviewing(t);
  const page = await fetch(new URL("api/events/stream?since=0&presence=1", r.url));
  const reader = page.body?.getReader();
  assert.ok(reader);
  t.after(() => reader.cancel());
  let heard = "";
  const decoder = new TextDecoder();
  const until = async (frame: string): Promise<void> => {
    const deadline = Date.now() + 30_000;
    while (!heard.includes(frame)) {
      assert.ok(Date.now() < deadline, `never heard ${frame} in ${heard}`);
      const { value } = await reader.read();
      heard += decoder.decode(value, { stream: true });
    }
    heard = heard.slice(heard.indexOf(frame) + frame.length);
  };
  const frame = (ids: readonly string[]) => `event: pickup\ndata: ${JSON.stringify({ ids })}\n\n`;
  await until(frame([]));

  const waiting = await r.listener();
  const posted = Date.now();
  const id = await r.post("are you there?");
  await until(frame([id]));
  const took = Date.now() - posted;
  t.diagnostic(`picked up ${took} ms after the post`);
  assert.ok(took < 8_000);
  assert.deepEqual((await r.state()).pickedUp, [id]);

  assert.equal(await waiting.done, newsOf(r.root));
  r.run([]);
  r.run(["reply", id, "--body", "Here."]);
  await until(frame([]));
  assert.deepEqual((await r.state()).pickedUp, []);
  // A harness with no listener hands comments over in the call that prints them.
  const next = await r.post("and in a loop?");
  r.run(["--wait", "0"], null);
  await until(frame([next]));
});

test("a listener started over unread news lets the agent read it before reporting it", async (t) => {
  const r = await reviewing(t);
  await r.post("read while the listener settles");
  // Started before the reading call, as when both go out in one turn.
  const early = r.start(["wait", "--timeout", "13"]);
  await sleep(1_000);
  assert.equal(count(r.run([]), "read while the listener settles"), 1);
  assert.equal(await early.done, quietOf(r.root));

  await r.post("nobody reads this");
  const began = Date.now();
  assert.equal(await r.start(["wait"]).done, newsOf(r.root));
  assert.ok(Date.now() - began > 8_000);
});

test("a replaced agent is told which threads nobody has answered", async (t) => {
  const r = await reviewing(t);
  const asked = await r.post("who answers this?");
  r.run([]);
  const replacement = r.run([], "agent-bbbbbbbb-0002");
  assert.ok(replacement.includes(`no reply yet: ${asked}\n`), replacement);
  r.run(["reply", asked, "--body", "I do."]);
  assert.ok(!r.run([], "agent-bbbbbbbb-0002").includes("no reply yet"));
});

test("a listener stops when the process it would wake is gone", async (t) => {
  const r = await reviewing(t);
  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], {
    encoding: "utf8",
  }).stdout;
  const out = spawnSync(BIN, ["wait"], {
    cwd: r.repo.dir,
    encoding: "utf8",
    env: { ...envOf(r.home, AGENT), CLAUDE_PID: gone },
  }).stdout;
  assert.equal(out, "follow-me: stopped listening\n");
});

test("the Stop hook holds a turn once for this agent's open review with no listener", async (t) => {
  const r = await reviewing(t);
  // It never holds a turn it already held, a subagent's, or another session's.
  assert.equal(r.stop([], { stop_hook_active: true }), "");
  assert.equal(r.stop([], { agent_id: "sub-1" }), "");
  assert.equal(r.stop([], {}, "agent-cccccccc-0003"), "");
  assert.equal(r.run(["hook"], AGENT, "not json"), "");

  const held = JSON.parse(r.stop(["sleep 100"]));
  assert.equal(held.decision, "block");
  assert.ok(held.reason.includes(`\`${listen(r.root)}\``), held.reason);
  assert.ok(held.reason.includes("run_in_background: true and timeout: 7200000"), held.reason);
  assert.ok(!held.reason.includes("\n"));
  // Once per lapse: a later turn is not held again for the same missing listener.
  assert.equal(r.stop(), "");

  // A listener that came and went is a new lapse.
  const waiting = await r.listener();
  assert.equal(r.stop([listen(r.root)]), "");
  waiting.child.kill("SIGKILL");
  await waiting.done;
  assert.ok(JSON.parse(r.stop()).decision);

  const again = await r.listener();
  r.run(["wait", "--off"]);
  assert.equal(await again.done, "follow-me: stopped listening\n");
  assert.equal(r.stop(), "");
  r.run([]);
  assert.ok(JSON.parse(r.stop()).decision);
  await fetch(new URL("api/end", r.url), { method: "POST" });
  r.run([]);
  assert.equal(r.stop(), "");
});

test("a comment posted before the branch moved is printed with its quote, ahead of the re-plan", async (t) => {
  const r = await reviewing(t);
  const file = join(r.repo.dir, "src", "lib.js");
  writeFileSync(file, readFileSync(file, "utf8").replace("division by zero", "cannot divide"));
  execFileSync("git", ["commit", "-q", "-am", "fix: say what went wrong"], { cwd: r.repo.dir });
  const state = await r.state();
  const commit = state.commits[0];
  const unit = state.units.find((u: { path: string }) => u.path === "src/lib.js");
  const res = await fetch(new URL("api/comments", r.url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      anchor: { kind: "hunk", unit: unit.id, commit: 0, changes: [], offsets: [0] },
      context: { commitMessage: commit.message, path: "src/lib.js" },
      body: "posted while you were committing",
      severity: "minor",
    }),
  });
  assert.equal(res.status, 201);

  const read = r.run(["--no-open"]);
  assert.match(read, /minor on src\/lib\.js:\d+ in commit 1/);
  assert.equal(count(read, "posted while you were committing"), 1);
  assert.ok(read.indexOf("posted while") < read.indexOf("assign the new units"), read);
  assert.equal(count(r.run(["--no-open"]), "posted while you were committing"), 0);
});

/** The `next:` lines and hook reasons that name a follow-me command without saying which review. */
function unnamed(out: string): string[] {
  return out
    .split("\n")
    .filter((line) => line.startsWith("next: ") && /follow-me /.test(line))
    .filter((line) => !line.includes("--branch feature"));
}

test("an agent on another branch still hears the review, and starts no other", async (t) => {
  const r = await reviewing(t);
  r.git("checkout", "-q", "main");
  const held = JSON.parse(r.stop()).reason;
  assert.ok(held.includes(`\`${listen(r.root)}\``), held);

  // What the hook named works from main, and so does a bare `wait`: it is the agent's one review.
  const named = await r.listener(["wait", "--branch", "feature"]);
  const bare = r.start(["wait"]);
  await sleep(1_000);
  await r.post("still heard from main?");
  assert.deepEqual(await Promise.all([named.done, bare.done]), [newsOf(r.root), newsOf(r.root)]);
  const read = r.run(["--branch", "feature"]);
  assert.equal(count(read, "still heard from main?"), 1);
  assert.deepEqual(unnamed(read), []);
  assert.equal(existsSync(join(r.repo.dir, ".follow-me", "main", "session.json")), false);

  // A branch with no review asks for nothing that would start one.
  assert.equal(
    r.run(["wait", "--branch", "main"]),
    `follow-me: no review of main here; nothing to listen for. Yours: \`${listen(r.root)}\`\n`,
  );
});

test("every next: line of a review names its repo and branch, shell-quoted", async (t) => {
  const r = await reviewing(t);
  const id = await r.post("name yourself");
  const read = r.run([]);
  const idle = r.run([]);
  const replied = r.run(["reply", id, "--body", "Done."]);
  const harnessless = r.run(["--wait", "0"], null);
  for (const out of [r.opened, read, idle, replied, harnessless])
    assert.deepEqual(unnamed(out), []);
  assert.ok(
    harnessless.includes(`run \`cd ${r.root} && follow-me --branch feature\` again`),
    harnessless,
  );

  assert.equal(shellWord("/plain/path-1.2/feat@x"), "/plain/path-1.2/feat@x");
  for (const word of ["it's", "a b", "$(touch nope)", "semi;colon", "back`tick", ""]) {
    const echoed = execFileSync("sh", ["-c", `printf %s ${shellWord(word)}`], { encoding: "utf8" });
    assert.equal(echoed, word);
  }
});

test("with two reviews open, the hook names the one nobody hears, and two listeners both stay", async (t) => {
  const r = await reviewing(t);
  r.git("branch", "other", "feature");
  r.run(["extract", "--branch", "other"]);
  const draft = readFileSync(join(r.dir, "draft.json"), "utf8");
  writeFileSync(join(r.repo.dir, ".follow-me", "other", "draft.json"), draft);
  r.run(["--branch", "other", "--no-open", "--reviewer"]);

  // Started together, as one turn starts them: neither may forget the other's review.
  for (let round = 0; round < 6; round++) {
    const both = [r.start(["wait", "--branch", "feature"]), r.start(["wait", "--branch", "other"])];
    await sleep(2_500);
    assert.deepEqual(
      both.map((w) => [w.out(), w.child.exitCode]),
      [
        ["", null],
        ["", null],
      ],
      `round ${round}`,
    );
    for (const w of both) w.child.kill("SIGKILL");
    await Promise.all(both.map((w) => w.done));
  }

  // Two listeners on one review do not cover the other.
  const twice = [
    r.start(["wait", "--branch", "feature"]),
    r.start(["wait", "--branch", "feature"]),
  ];
  await sleep(2_500);
  const tasks = [listen(r.root), listen(r.root)];
  const reason = JSON.parse(r.stop(tasks)).reason;
  assert.ok(reason.includes(`\`${listen(r.root, "other")}\``), reason);
  assert.ok(!reason.includes("--branch feature"), reason);
  for (const w of twice) w.child.kill("SIGKILL");
});

test("a thread answered only with an interim reply stays owed until the final one", async (t) => {
  const r = await reviewing(t);
  const id = await r.post("please change this");
  r.run([]);
  r.run(["reply", id, "--interim", "--body", "On it."]);
  assert.ok(r.run([]).includes(`no reply yet: ${id}\n`));
  r.run(["reply", id, "--body", "Done in 0123abc."]);
  assert.ok(!r.run([]).includes("no reply yet"));
});

test("the cursor stays put until what was printed has left the process", async (t) => {
  const r = await reviewing(t);
  await r.post("not out yet");
  const { port } = JSON.parse(readFileSync(join(r.home, "server.json"), "utf8"));
  const [summary] = await listSessions(port);
  assert.ok(summary);
  const before = r.cursor();
  const real = process.stdout.write.bind(process.stdout);
  t.after(() => {
    process.stdout.write = real;
  });
  let leave: ((error?: Error | null) => void) | undefined;
  process.stdout.write = (chunk: string | Uint8Array, ...args: unknown[]): boolean => {
    const done = args.find((a) => typeof a === "function");
    if (chunk !== "" || typeof done !== "function")
      return Reflect.apply(real, null, [chunk, ...args]);
    leave = (error) => done(error);
    return false;
  };
  const taking = takeNews(r.dir, { port, summary }, async (_events, news) => news.length);
  const failed = assert.rejects(taking, /EPIPE/);
  const deadline = Date.now() + 20_000;
  while (leave === undefined && Date.now() < deadline) await sleep(20);
  assert.ok(leave, "the cursor was moved without waiting for the output to leave");
  await sleep(200);
  assert.equal(r.cursor(), before);
  leave(new Error("write EPIPE"));
  await failed;
  process.stdout.write = real;
  assert.equal(r.cursor(), before);
  assert.equal(count(r.run([]), "not out yet"), 1);
});

test("a lock left by a dead process is cleared at once, and a silent holder is waited out", async (t) => {
  const r = await reviewing(t);
  const lock = join(r.dir, "cursor.lock");
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], {
    encoding: "utf8",
  }).stdout;
  await r.post("behind a dead lock");
  writeFileSync(lock, `${dead}\n`);
  const cleared = r.call([]);
  assert.equal(count(cleared.out, "behind a dead lock"), 1);
  assert.equal(cleared.err, "");

  // This test runner's pid is alive and is no follow-me: a pid the system gave to someone else.
  await r.post("behind a reused pid");
  writeFileSync(lock, `${process.pid}\n`);
  const began = Date.now();
  const waited = r.call([]);
  assert.equal(count(waited.out, "behind a reused pid"), 1);
  assert.match(waited.err, /waiting for another follow-me \(pid \d+\)/);
  assert.ok(Date.now() - began < 45_000);
  assert.equal(existsSync(lock), false);
});

test("after a submit and a moved branch, one next: line, and none says the reviewer is working", async (t) => {
  const r = await reviewing(t);
  await r.post("before submit");
  await fetch(new URL("api/submit", r.url), { method: "POST" });
  const file = join(r.repo.dir, "src", "lib.js");
  writeFileSync(file, readFileSync(file, "utf8").replace("division by zero", "cannot divide"));
  r.git("commit", "-q", "-am", "fix: say what went wrong");
  const out = r.run(["--no-open"], null);
  assert.equal(count(out, "the reviewer submitted the review"), 1);
  assert.equal(out.split("\n").filter((l) => l.startsWith("next: ")).length, 1, out);
  assert.ok(!out.includes("the reviewer is still working"), out);
});

test("after three quiet rounds the listener stops, the page says so, and a call resumes it", async (t) => {
  const r = await reviewing(t);
  assert.equal(r.run(["wait", "--timeout", "1"]), quietOf(r.root));
  assert.equal(r.run(["wait", "--timeout", "1"]), quietOf(r.root));
  const last = r.run(["wait", "--timeout", "1"]);
  assert.equal(
    last,
    `follow-me: three listeners heard nothing, so listening stopped. Start no other; \`cd ${r.root} && follow-me --branch feature\` picks it up when the user is back\n`,
  );
  const resting = (await r.state()).agent;
  assert.deepEqual([resting.listening, resting.rested], [false, true]);
  assert.equal(r.stop(), "");

  assert.ok(r.run([]).includes(start(r.root)));
  const back = await r.listener();
  assert.equal((await r.state()).agent.rested, undefined);
  back.child.kill("SIGKILL");
});

/** Braces that pair up, which the halved plan's first commit does not have. */
const BALANCED = "test $(grep -o '{' {file} | wc -l) -eq $(grep -o '}' {file} | wc -l)";

/** A --syntax command that holds the checks until `release`, and then checks braces. */
function slowCheck(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "follow-me-slow-"));
  const open = join(dir, "open");
  // A check a failed test left waiting ends when the folder goes.
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    args: [
      "--no-open",
      "--author",
      "--syntax",
      `while [ -d '${dir}' ] && [ ! -f '${open}' ]; do sleep 0.05; done; ${BALANCED}`,
    ],
    release: () => writeFileSync(open, ""),
  };
}

async function until(what: string, done: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!(await done())) {
    assert.ok(Date.now() < deadline, `never: ${what}`);
    await sleep(100);
  }
}

test("the agent hears the reviewer while slow checks run, and the split follows", async (t) => {
  const check = slowCheck(t);
  const r = await reviewing(t, check.args);
  const split = () => {
    try {
      r.git("rev-parse", "--verify", "--quiet", "feature-split");
      return true;
    } catch {
      return false;
    }
  };
  // The launch comes back with the page up, the checks still going, and the listener asked for.
  assert.match(r.opened, /^follow-me review: \S+$/m);
  assert.ok(r.opened.includes("the checks of plan v1 are still running; the listener wakes you"));
  assert.ok(r.opened.endsWith(`next: ${start(r.root)}\n`), r.opened);
  assert.equal(split(), false);

  const waiting = await r.listener();
  const id = await r.post("can you hear me now?");
  assert.equal(await waiting.done, newsOf(r.root));
  // Reading and replying wait for nothing the checks hold.
  const read = r.call([]);
  assert.equal(count(read.out, "can you hear me now?"), 1);
  assert.ok(read.out.includes("the checks of plan v1 are still running\n"), read.out);
  assert.equal(read.err, "");
  r.run(["reply", id, "--body", "Yes."]);
  assert.equal(split(), false);

  const after = await r.listener();
  check.release();
  await until("the split was written", split);
  // Checks that pass wake nobody.
  await sleep(1_500);
  assert.equal(after.out(), "");
  assert.ok(!r.run([]).includes("still running"));
});

test("checks that fail beside the agent wake it, and the next: line says what to fix", async (t) => {
  const check = slowCheck(t);
  const r = await reviewing(t, check.args, true);
  const waiting = await r.listener();
  check.release();
  assert.equal(
    await waiting.done,
    `follow-me: the plan on the page did not pass its checks: run \`cd ${r.root} && follow-me --branch feature\`\n`,
  );
  const read = r.run([]);
  const fix = `next: fix .follow-me/feature/draft.json so every file parses, then run \`cd ${r.root} && follow-me --branch feature\` again; the page takes it as a new plan version and keeps the comments; ${start(r.root)}\n`;
  assert.ok(read.endsWith(fix), read);
  // Told once: the next listener waits for something new.
  const next = await r.listener();
  await sleep(1_000);
  assert.equal(next.out(), "");
  next.child.kill("SIGKILL");
});

test("a submit during slow checks: the report waits for the split, and holds no other reader up", async (t) => {
  const check = slowCheck(t);
  const r = await reviewing(t, check.args);
  await fetch(new URL("api/submit", r.url), { method: "POST" });
  const reading = r.start([]);
  await until("the report was printed", () => reading.out().includes("# Review of plan v1"));
  await sleep(1_000);
  // It waits to say whether the split is there, so it has not said what is next.
  assert.equal(reading.child.exitCode, null);
  assert.ok(!reading.out().includes("next: "), reading.out());

  const other = r.call([]);
  assert.equal(other.err, "");
  assert.ok(other.out.includes("the checks of plan v1 are still running\n"), other.out);

  check.release();
  const out = await reading.done;
  assert.ok(!out.includes("was not written"), out);
  assert.ok(
    out.endsWith(
      `next: done; the user can port it with \`cd ${r.root} && follow-me report --json --branch feature\`; page still open: ${start(r.root)}\n`,
    ),
    out,
  );
});

test("with a listener already running, the next: line says what to do and then that it wakes you", async (t) => {
  const r = await reviewing(t);
  await r.post("read me with a listener up");
  // As after a held turn: the listener is started again before the news is read.
  const waiting = await r.listener();
  const read = r.run([]);
  const answer = `\`cd ${r.root} && follow-me reply <id> --body "<markdown>" [--diagram file] --branch feature\``;
  assert.ok(
    read.endsWith(`next: answer with ${answer}; the listener wakes you when the reviewer posts\n`),
    read,
  );
  waiting.child.kill("SIGKILL");
});

test("a launch prints what its checks said when they end in time, passed or not", async (t) => {
  const passed = await reviewing(t, ["--no-open", "--author"], false, 60_000);
  assert.match(passed.opened, /^created feature-split at [0-9a-f]{12} from plan v1 \(1 commit\)$/m);
  assert.match(passed.opened, /^proof: feature-split\^\{tree\} [0-9a-f]{40} equals /m);
  assert.ok(!passed.opened.includes("still running"));

  const failed = await reviewing(t, ["--no-open", "--author"], true, 60_000);
  assert.match(failed.opened, /^commit 1: src\/guard\.js: line 3: SyntaxError/m);
  assert.match(failed.opened, /^feature-split not written: fix the commits above$/m);
  assert.match(failed.opened, /^next: fix \.follow-me\/feature\/draft\.json so every file parses/m);
});
