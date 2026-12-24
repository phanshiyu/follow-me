/**
 * A random test of the finish, run by hand: `node test/draft-finish-chaos.ts [runs] [seed]`.
 * Each run reviews a throwaway repository, presses Commit, and then does things to it at random
 * moments: saves, branch switches, commits, merges, staging, a kill. Afterwards it checks that
 * nothing the reader had not seen was committed, that the branch and index are finished or as they
 * were, and that a split left behind can still be written.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DraftState, FinishStatus } from "../src/types.ts";
import { type Review, review } from "./draft-review.ts";

const [runs = "50", firstSeed = String(Date.now() % 100_000)] = process.argv.slice(2);

/** mulberry32: small, seeded, and good enough to pick moments with. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lines = (name: string) =>
  Array.from({ length: 6 }, (_, i) => `export const ${name}${i} = ${i};\n`).join("");
const base = {
  "a.ts": "export const a = 0;\n",
  "b.ts": "export const b = 0;\n",
  "c.txt": "kept\n",
};
const tip = {
  "a.ts": `export const a = 0;\n${lines("one")}`,
  "b.ts": `export const b = 0;\n${lines("two")}`,
};
const FILES = ["a.ts", "b.ts", "c.txt", "new.ts", "scratch.txt"];
const UNSEEN = "unseen";
const DELAYS = [0, 5, 20, 40, 80, 120, 180, 250, 350, 450, 600, 800, 1000, 1400];

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Event = "save" | "switch" | "commit" | "merge" | "stage" | "amend" | "kill" | "save-new";
const EVENTS: readonly Event[] = [
  "save",
  "save",
  "save-new",
  "switch",
  "commit",
  "merge",
  "stage",
  "amend",
  "kill",
  "kill",
];

function read(r: Review, path: string): string | null {
  const at = join(r.repo.dir, path);
  return existsSync(at) ? readFileSync(at, "utf8") : null;
}

const index = (r: Review) => r.repo.git("ls-files", "--stage", "--", ".", ":!.follow-me");
const rev = (r: Review, name: string) => r.repo.git("rev-parse", name).trim();

/** A file of a commit, or null when the commit does not have it. */
function blob(r: Review, commit: string, path: string): string | null {
  try {
    return execFileSync("git", ["show", `${commit}:${path}`], {
      cwd: r.repo.dir,
      stdio: "pipe",
    }).toString();
  } catch {
    return null;
  }
}

const names = (text: string) => text.split("\n").filter((line) => line !== "");

async function draftOf(r: Review, paths: readonly string[]): Promise<DraftState> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const { draft } = await r.state();
    const held = [...(draft?.files ?? []), ...(draft?.names ?? [])].map((f) => String(f.path));
    if (draft !== null && paths.every((p) => held.includes(p))) {
      await later(250);
      const again = (await r.state()).draft;
      if (again?.content === draft.content) return again;
    }
    if (Date.now() > deadline) throw new Error(`the draft never held ${paths}, only ${held}`);
    await later(50);
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** How the finish ended, or "killed" when its server is gone. */
async function outcome(r: Review, pid: number): Promise<FinishStatus | "killed"> {
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    if (!alive(pid)) return "killed";
    try {
      const status: FinishStatus | null = JSON.parse((await r.state()).text).finish;
      if (status !== null && status.state !== "working") return status;
    } catch {
      // The server is going, or gone.
    }
    await later(30);
  }
  throw new Error("the finish never ended");
}

async function once(seed: number) {
  const next = random(seed);
  const pick = <T>(from: readonly T[]): T => {
    const found = from[Math.floor(next() * from.length)];
    if (found === undefined) throw new Error("nothing to pick");
    return found;
  };
  const chance = (p: number) => next() < p;
  const cleanups: (() => unknown)[] = [];
  const t = {
    after: (fn?: unknown) => void cleanups.push(fn instanceof Function ? () => fn() : () => {}),
  };
  const failures: string[] = [];
  const told: string[] = [];
  try {
    const r = await review(t, base, tip, { commits: [["a.ts"], ["b.ts"]] });
    r.repo.git("branch", "side");
    await r.follow();
    const sleep = pick([0, 0, 0.1, 0.3, 0.8]);
    const refuses = chance(0.08);
    const hook = join(r.repo.dir, ".git", "hooks", "pre-commit");
    writeFileSync(hook, `#!/bin/sh\nsleep ${sleep}\n${refuses ? "exit 1" : "exit 0"}\n`);
    chmodSync(hook, 0o755);

    const fixed = ["a.ts"];
    r.repo.write("a.ts", tip["a.ts"].replace("one2 = 2", "one2 = 22"));
    if (chance(0.5)) {
      r.repo.write("b.ts", tip["b.ts"].replace("two3 = 3", "two3 = 33"));
      fixed.push("b.ts");
    }
    if (chance(0.4)) {
      r.repo.write("new.ts", "export const fresh = 1;\n");
      r.repo.git("add", "new.ts");
      fixed.push("new.ts");
    }
    const untracking = chance(0.25);
    if (untracking) {
      r.repo.git("rm", "--quiet", "--cached", "c.txt");
      fixed.push("c.txt");
    }
    const scratch = chance(0.3);
    if (scratch) {
      r.repo.write("scratch.txt", "mine\n");
      fixed.push("scratch.txt");
    }
    // A staged version of a drafted file that the working tree has moved past.
    if (chance(0.25)) {
      const now = read(r, "a.ts") ?? "";
      r.repo.write("a.ts", `${now}// staged\n`);
      r.repo.git("add", "a.ts");
      r.repo.write("a.ts", now);
    }
    const draft = await draftOf(r, fixed);
    /** What the page shows as it is pressed: the files as they are now. */
    const seen = new Map(FILES.map((path) => [path, read(r, path)]));
    const before = { head: rev(r, "feat"), side: rev(r, "side"), index: index(r) };
    const { pid } = r.server();
    // A kill at an exact step of a ref's move, which chance moments rarely hit. Only the server's
    // own git may strike, since this run's git commands fire the same hooks.
    const step = chance(0.3)
      ? { state: pick(["prepared", "committed"]), ref: pick(["feat", "feat-split"]) }
      : null;
    if (step !== null) {
      const at = join(r.repo.dir, ".git", "hooks", "reference-transaction");
      const mine = `[ "$(ps -o ppid= -p $PPID | tr -d ' ')" = "${pid}" ]`;
      const asked = `[ "$1" = ${step.state} ] && grep -q " refs/heads/${step.ref}$"`;
      writeFileSync(at, `#!/bin/sh\n${asked} && ${mine} && kill -9 ${pid}\nexit 0\n`);
      chmodSync(at, 0o755);
      told.push(`kill-at-${step.ref}-${step.state}`);
    }
    const loose = draft.commits.length > 2 ? { into: 0 } : null;
    const asked = await fetch(`${r.url}api/finish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: draft.content,
        include: [],
        leaveOut: scratch ? ["scratch.txt"] : [],
        loose,
      }),
    });
    if (asked.status !== 202) throw new Error(`the press got ${asked.status}`);

    /** What the run itself wrote or did, which the checks allow for. */
    const saved = new Map<string, string>();
    const did = new Set<Event>();
    let count = 0;
    const act = (event: Event) => {
      try {
        if (event === "save" || event === "save-new") {
          const path = event === "save-new" ? "new.ts" : pick(["a.ts", "b.ts"]);
          const text = `${read(r, path) ?? ""}// ${UNSEEN} ${count++}\n`;
          r.repo.write(path, text);
          saved.set(path, text);
        } else if (event === "switch") r.repo.git("checkout", "--quiet", "side");
        else if (event === "commit") {
          r.repo.git("commit", "--quiet", "--no-verify", "--all", "--message", "agent");
        } else if (event === "merge") {
          const tree = rev(r, "main^{tree}");
          const theirs = r.repo.git("commit-tree", tree, "-p", "main", "-m", "theirs").trim();
          r.repo.git("merge", "--quiet", "--no-ff", "--no-commit", theirs);
        } else if (event === "stage") r.repo.git("add", "--", pick(["a.ts", "b.ts"]));
        else if (event === "amend") {
          r.repo.git("commit", "--quiet", "--no-verify", "--amend", "--message", "amended");
        } else process.kill(pid, "SIGKILL");
        did.add(event);
        told.push(event);
      } catch {
        // git refused while the finish held the index, which is as it should be.
        told.push(`${event} refused`);
      }
    };
    const events = Array.from({ length: pick([0, 1, 1, 1, 2, 2, 3]) }, () => ({
      at: pick(DELAYS),
      event: pick(EVENTS),
    })).sort((a, b) => a.at - b.at);
    let waited = 0;
    for (const { at, event } of events) {
      await later(at - waited);
      waited = at;
      told.push(`@${at}`);
      act(event);
    }
    const status = await outcome(r, pid);
    told.push(status === "killed" ? "killed" : status.state);
    if (status !== "killed" && status.state === "failed") told.push(`(${status.reason})`);
    // Git's own children may still be at work after a kill; then the agent's next call.
    if (status === "killed") await later(1200);
    const revive = r.run("--no-open", "--wait", "0");
    if (status === "killed" && revive.code !== 0) told.push(`revive: ${revive.out.slice(-200)}`);

    const wrong = (what: string) => failures.push(what);
    const made = names(
      r.repo.git("log", "--all", "--reflog", "--format=%H", "--grep", "^Apply review fixes$"),
    );
    for (const commit of made) {
      const changed = names(r.repo.git("diff-tree", "-r", "--name-only", "--no-commit-id", commit));
      for (const path of changed) {
        const got = blob(r, commit, path);
        const want = path === "c.txt" && untracking ? null : (seen.get(path) ?? null);
        // What the agent itself committed first is the parent's business, not follow-me's.
        if (got !== want) wrong(`${path} was committed as something the page had not shown`);
      }
      if (
        rev(r, "side") !== before.side &&
        names(r.repo.git("branch", "--contains", commit)).some((b) => b.includes("side"))
      ) {
        wrong("the fixes landed on another branch");
      }
    }
    for (const commit of names(r.repo.git("rev-list", "main..feat-split"))) {
      for (const path of FILES) {
        if (blob(r, commit, path)?.includes(UNSEEN)) wrong(`the split holds an unseen ${path}`);
      }
    }
    if (rev(r, "side") !== before.side && !(did.has("commit") || did.has("amend"))) {
      wrong("the other branch moved");
    }
    const finished = made.length > 0;
    if (made.length > 1) wrong("two commits were made of one press");
    const touched = ["stage", "commit", "merge", "switch", "amend"].some((e) =>
      did.has(e as Event),
    );
    if (!finished && !touched && index(r) !== before.index) wrong("the index changed for nothing");
    if (!finished && !did.has("commit") && !did.has("amend") && rev(r, "feat") !== before.head) {
      wrong("the branch moved for nothing");
    }
    if (finished && !touched) {
      const staged = names(
        r.repo.git("diff", "--cached", "--name-only", "--", ".", ":!.follow-me"),
      );
      if (staged.length > 0) wrong(`left staged after finishing: ${staged}`);
    }
    if (!did.has("switch") && !did.has("merge")) {
      for (const path of FILES) {
        const want = saved.get(path) ?? seen.get(path) ?? null;
        if (read(r, path) !== want) wrong(`${path} was changed on disk`);
      }
    }
    if (status !== "killed" && status.state === "done" && !finished && status.commit !== null) {
      wrong("done was said and nothing was committed");
    }
    const git = join(r.repo.dir, ".git");
    for (const name of readdirSync(git)) {
      if (name === "index.lock" || name.startsWith("follow-me-finish-")) wrong(`left ${name}`);
    }
    // Nothing done to the repository, and the branch has the commit: the split must still be had.
    if (finished) note("a commit was made");
    if (status === "killed" && step !== null && !alive(pid))
      note(`killed at ${step.ref} ${step.state}`);
    if (finished && !touched && failures.length === 0) {
      rmSync(join(git, "hooks", "reference-transaction"), { force: true });
      const stuck = await unsplit(r);
      if (stuck !== null) wrong(stuck);
    }
  } catch (error) {
    failures.push(`the run broke: ${error instanceof Error ? error.stack : error}`);
  } finally {
    for (const cleanup of cleanups) await cleanup();
  }
  return { failures, told };
}

const same = (r: Review) => rev(r, "feat^{tree}") === rev(r, "feat-split^{tree}");

/** Null once the split holds what the branch does, pressing Commit again if it takes that. */
async function unsplit(r: Review): Promise<string | null> {
  if (same(r)) return null;
  note("split left behind");
  await r.follow();
  await later(1500);
  const { draft } = await r.state();
  if (draft === null || draft.files.length + draft.names.length === 0) {
    return "the split is behind and the page offers nothing to commit";
  }
  // What the dialog asks about: a removal the page draws is not among it.
  const drawn = new Set(draft.files.map((f) => f.path));
  const names = draft.names.flatMap((n) =>
    n.why === "removed" && drawn.has(n.path) ? [] : [n.path],
  );
  const asked = await fetch(`${r.url}api/finish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      content: draft.content,
      include: [],
      leaveOut: names,
      loose: draft.commits.length > 2 ? { into: 0 } : null,
    }),
  });
  if (asked.status !== 202) return `pressing again got ${asked.status}`;
  const status = await outcome(r, r.server().pid);
  if (status !== "killed" && status.state === "done" && same(r)) return null;
  const why = status !== "killed" && status.state === "failed" ? status.reason : "";
  return `the split stayed behind after pressing again: ${why}`;
}

const say = (line: string) => process.stdout.write(`${line}\n`);
/** How often each harder case came up, to see that the runs reach them. */
const reached = new Map<string, number>();
const note = (what: string) => reached.set(what, (reached.get(what) ?? 0) + 1);

const tally = new Map<string, number>();
let failed = 0;
for (let i = 0; i < Number(runs); i++) {
  const seed = Number(firstSeed) + i;
  const { failures, told } = await once(seed);
  const ended = told.find((w) => w === "done" || w === "failed" || w === "killed") ?? "broke";
  tally.set(ended, (tally.get(ended) ?? 0) + 1);
  if (failures.length > 0) {
    failed++;
    say(`seed ${seed}: ${failures.join("; ")}\n  ${told.join(" ")}`);
  }
  if ((i + 1) % 25 === 0) say(`${i + 1} runs, ${failed} broke the rule`);
}
say(
  `${runs} runs from seed ${firstSeed}: ${failed} broke the rule; ${[...tally].map(([k, n]) => `${n} ${k}`).join(", ")}`,
);
say([...reached].map(([k, n]) => `${k}: ${n}`).join("; "));
process.exit(failed === 0 ? 0 : 1);
