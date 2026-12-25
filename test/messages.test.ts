/** Commit messages changed on the page: the rules, then a real review taken through to git. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, watch as watchFolder, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadDiff } from "../src/git.ts";
import { carried, handEdit, rewriteOf, splitTrailers } from "../src/message-text.ts";
import type { Messages, PlacedEdit } from "../src/types.ts";
import { drafted, ended, fixedA, head, open, post, press } from "./draft-finishing.ts";
import { type Review, review } from "./draft-review.ts";

const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));

const message = (made: ReturnType<typeof rewriteOf>): string => {
  assert.ok("message" in made, "problem" in made ? made.problem : "");
  return made.message;
};

const CURRENT = [
  "feat(upload): retry a chunk that fails (#12)",
  "",
  "A dropped connection failed the whole upload. See #40.",
  "",
  "Closes #41",
  "Co-Authored-By: Claude <noreply@anthropic.com>",
].join("\n");

test("a rewrite keeps the trailers, the prefix and every issue reference", () => {
  const made = message(
    rewriteOf("retry failed chunks\n\nOne dropped line failed everything.", CURRENT),
  );
  assert.equal(
    made,
    [
      "feat(upload): retry failed chunks",
      "",
      "One dropped line failed everything.",
      "",
      "Closes #41",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
      "Refs: #12, #40",
    ].join("\n"),
  );
  // Trailers the agent made up are not taken.
  const forged = message(
    rewriteOf("retry failed chunks (#12) #40\n\nSigned-off-by: Someone <s@x>", CURRENT),
  );
  assert.ok(!forged.includes("Signed-off-by"), forged);
  assert.equal(splitTrailers(forged).trailers, splitTrailers(CURRENT).trailers);
});

test("what is not a commit message is refused", () => {
  const refused = (raw: unknown) => {
    const made = rewriteOf(raw, "Add a limiter\n\nSo one caller cannot take it all.");
    assert.ok("problem" in made, JSON.stringify(made));
  };
  refused(12);
  refused("");
  refused("Here is a shorter version:\n\nAdd limiter");
  refused("# Add limiter");
  refused("Add limiter\nwith no blank line after it");
  refused("Add limiter\n\n```ts\nconst x = 1\n```");
  refused("Add limiter\n\n![x](http://example.com/a.png)");
  refused('Add limiter\n\n<img src="http://example.com/a">');
  refused(`Add ‮ limiter`);
  refused("x".repeat(73));
  refused(`Add limiter\n\n${"y ".repeat(1500)}`);
  refused("Add a limiter\n\nSo one caller cannot take it all.");
});

const said = (...commits: [string, string][]) =>
  commits.map(([message, units]) => ({ message, units: units.split(" "), files: [] }));

test("a commit is followed into a new plan only where that can be said", () => {
  const places = (old: [string, string][], next: [string, string][]) =>
    carried(said(...old), said(...next));
  // Reordered, with the same words twice and the same words swapped.
  assert.deepEqual(
    places(
      [
        ["wip", "1"],
        ["wip", "2"],
      ],
      [
        ["wip", "2"],
        ["wip", "1"],
      ],
    ),
    [1, 0],
  );
  assert.deepEqual(
    places(
      [
        ["A", "1"],
        ["B", "2"],
      ],
      [
        ["B", "1"],
        ["A", "2"],
      ],
    ),
    [0, 1],
  );
  // Retitled by the agent, and grown a little.
  assert.deepEqual(places([["one", "1 2 3"]], [["other", "1 2 3 4"]]), [0]);
  // Split in half: the half that kept the words; with both keeping them, neither.
  assert.deepEqual(
    places(
      [["wip", "1 2"]],
      [
        ["wip", "1"],
        ["rest", "2"],
      ],
    ),
    [0],
  );
  assert.deepEqual(
    places(
      [["wip", "1 2"]],
      [
        ["wip", "1"],
        ["wip", "2"],
      ],
    ),
    [null],
  );
  assert.deepEqual(
    places(
      [["wip", "1 2"]],
      [
        ["a", "1"],
        ["b", "2"],
      ],
    ),
    [null],
  );
  // Merged: the one whose words the new commit says; the other has nowhere to go.
  assert.deepEqual(
    places(
      [
        ["A", "1"],
        ["B", "2"],
      ],
      [["A", "1 2"]],
    ),
    [0, null],
  );
  assert.deepEqual(
    places(
      [
        ["A", "1"],
        ["B", "2"],
      ],
      [["both", "1 2"]],
    ),
    [null, null],
  );
  // All the code saved over: the words alone never place it.
  assert.deepEqual(places([["one", "1"]], [["one", "3"]]), [null]);
  // With the same files too, they do, where each side has one commit of that title.
  const over = (title: string, units: string) => ({
    message: `${title}\n\nBody.`,
    units: [units],
    files: ["a.ts"],
  });
  assert.deepEqual(carried([over("one", "1")], [over("one", "2")]), [0]);
  assert.deepEqual(carried([over("one", "1")], [over("one", "2"), over("one", "3")]), [null]);
  assert.deepEqual(carried([over("one", "1")], [{ ...over("one", "2"), files: ["b.ts"] }]), [null]);
});

const messages = async (r: Review): Promise<Messages> =>
  JSON.parse((await r.state()).text).messages;

/** The plan version on the page, which every write by a commit's place names. */
const version = async (r: Review): Promise<number> => (await messages(r)).version;

/** The full message of each commit the split holds, oldest first. */
const splitSays = (r: Review): string[] =>
  r.repo.git("log", "--reverse", "--format=%B%x00", "main..feat-split").split("\0").slice(0, -1);

const suggest = (r: Review, id: string, input: string, ...args: string[]) => {
  const env = { ...process.env, HOME: r.home, FOLLOW_ME_HOME: r.stateDir };
  const run = spawnSync(process.execPath, [BIN, "suggest", id, ...args], {
    cwd: r.repo.dir,
    env,
    input,
    encoding: "utf8",
  });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
};

test("a changed message alone commits to the split and leaves the branch alone", async (t) => {
  const { r } = await open(t);
  const before = { head: head(r), split: splitSays(r).map((m) => m.trim()) };
  assert.deepEqual(before.split, ["commit 1", "commit 2"]);

  const kept = await post(r, "api/messages", {
    version: 1,
    commit: 1,
    was: "commit 2",
    message: "Say two\n\nIn my own words, with `code` and\n\nRefs: #7",
  });
  assert.equal(kept.status, 200, await kept.clone().text());
  const view = await messages(r);
  assert.equal(view.edits[0]?.commit, 1);
  // Changed elsewhere since it was read: never written over unseen.
  const lost = { commit: 1, was: "commit 2", message: "Lost" };
  const stale = await post(r, "api/messages", { ...lost, version: 1 });
  assert.equal(stale.status, 409);
  // Nor a commit named by its place in a plan the reader no longer sees.
  const now = (await messages(r)).edits[0]?.now;
  const gone = await post(r, "api/messages", { ...lost, was: now, version: 0 });
  assert.equal(gone.status, 409);
  assert.equal((await post(r, "api/requests", { kind: "rewrite", commit: 1 })).status, 409);
  // The split and the branch wait for Commit.
  assert.deepEqual(
    splitSays(r).map((m) => m.trim()),
    before.split,
  );

  // A clean tree gives the page no draft, which it says with 0.
  const old = { content: 0, messages: view.rev - 1, include: [], leaveOut: [], loose: null };
  await post(r, "api/finish", old);
  const refused = await ended(r);
  assert.equal(refused.state, "failed");

  await post(r, "api/finish", { ...old, messages: view.rev });
  const done = await ended(r);
  assert.ok(done.state === "done", JSON.stringify(done));
  assert.equal(done.commit, null);
  assert.equal(head(r), before.head, "the branch got a commit although no file changed");
  assert.deepEqual(
    splitSays(r).map((m) => m.trim()),
    ["commit 1", "Say two\n\nIn my own words, with `code` and\n\nRefs: #7"],
  );
  const after = await messages(r);
  assert.deepEqual(after.edits, []);
  const state = JSON.parse((await r.state()).text);
  assert.equal(state.commits[1].message.split("\n")[0], "Say two");
});

test("a changed message and a fix land in one commit, and the branch gets only the fix", async (t) => {
  const { r } = await open(t);
  r.repo.write("a.ts", fixedA);
  await drafted(r, ["a.ts"]);
  const named = { commit: 0, was: "commit 1", message: "Name one eleven" };
  await post(r, "api/messages", { ...named, version: 1 });
  const view = await messages(r);
  const draft = await drafted(r, ["a.ts"]);
  await post(r, "api/finish", {
    content: draft.content,
    messages: view.rev,
    include: [],
    leaveOut: [],
    loose: null,
  });
  const done = await ended(r);
  assert.ok(done.state === "done", JSON.stringify(done));
  assert.deepEqual(
    splitSays(r).map((m) => m.trim()),
    ["Name one eleven", "commit 2"],
  );
  assert.match(r.repo.git("log", "-1", "--format=%s", "feat"), /^Apply review fixes/);
  assert.equal(
    r.repo.git("rev-parse", "feat^{tree}"),
    r.repo.git("rev-parse", "feat-split^{tree}"),
  );
});

test("a rewrite reaches the listening agent, whose versions are checked and can be cancelled", async (t) => {
  const { r } = await open(t);
  const asked = await post(r, "api/requests", { kind: "rewrite", commit: 0, version: 1 });
  assert.equal(asked.status, 201, await asked.clone().text());
  const { id } = JSON.parse(await asked.text());
  // Asking twice is one request.
  const again = await post(r, "api/requests", { kind: "rewrite", commit: 0, version: 1 });
  assert.equal(JSON.parse(await again.text()).id, id);

  const heard = r.run("--wait", "5").out;
  assert.ok(heard.includes(`rewrite the message of commit 1 (${id})`), heard);
  assert.ok(heard.includes(`follow-me suggest ${id}`), heard);
  assert.equal((await messages(r)).requests[0]?.picked, true, "the page is not told it was taken");

  // One version as plain text on stdin, quotes, braces and backticks as they are.
  const first = suggest(r, id, "Add one\n", "--as", "shorter");
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /sent shorter\nnext: send plainer, why with .*suggest/);
  const heading = suggest(r, id, "# Heading", "--as", "plainer");
  assert.equal(heading.code, 1, heading.out);
  assert.match(heading.out, /refused plainer: /);
  const unseen = suggest(r, id, "", "--as", "why", "--fail", "no \u0007 reason");
  assert.equal(unseen.code, 1, unseen.out);
  assert.match(unseen.out, /refused why: the reason has control/);
  const failed = suggest(r, id, "", "--as", "why", "--fail", "no reason given");
  assert.equal(failed.code, 0, failed.out);
  const [request] = (await messages(r)).requests;
  assert.deepEqual(request?.options, {
    shorter: { message: "Add one" },
    why: { failed: "no reason given" },
  });

  const cancelled = await fetch(`${r.url}api/requests/${id}`, { method: "DELETE" });
  assert.equal(cancelled.status, 200);
  const late = suggest(r, id, "Add one plainly", "--as", "plainer");
  assert.equal(late.code, 1);
  assert.match(late.out, /cancelled/);
});

test("someone else's branch has no message to change or rewrite", async (t) => {
  const { r } = await open(t, { stranger: true });
  const edit = await post(r, "api/messages", {
    version: 1,
    commit: 0,
    was: "commit 1",
    message: "Mine",
  });
  assert.equal(edit.status, 409);
  const ask = await post(r, "api/requests", { kind: "rewrite", commit: 0, version: 1 });
  assert.equal(ask.status, 409);
});

/** The page's messages after a Commit, once the split holds them. */
const commitAll = async (r: Review): Promise<void> => {
  const view = await messages(r);
  const draft = JSON.parse((await r.state()).text).draft;
  const asked = await post(r, "api/finish", {
    content: draft?.content ?? 0,
    messages: view.rev,
    include: [],
    leaveOut: [],
    loose: null,
  });
  assert.equal(asked.status, 202, await asked.text());
  const done = await ended(r);
  assert.ok(done.state === "done", JSON.stringify(done));
};

/** What the page shows each commit saying: the plan's words with the reader's over them. */
const shown = async (r: Review): Promise<string[]> => {
  const state = JSON.parse((await r.state()).text);
  const now = new Map(state.messages.edits.map((e: PlacedEdit) => [e.commit, e.now]));
  return state.commits.map((c: { message: string }, i: number) =>
    String(now.get(i) ?? c.message).trim(),
  );
};

const change = async (r: Review, commit: number, was: string, message: string): Promise<void> => {
  const body = { commit, was, message, version: await version(r) };
  const kept = await post(r, "api/messages", body);
  assert.equal(kept.status, 200, await kept.clone().text());
};

const three = {
  "a.ts": "export const a = 0;\n",
  "b.ts": "export const b = 0;\n",
  "c.ts": "export const c = 0;\n",
};
const threeTip = {
  "a.ts": "export const a = 1;\n",
  "b.ts": "export const b = 1;\n",
  "c.ts": "export const c = 1;\n",
};
const thrice = async (t: TestContext, said: readonly string[]) => {
  const r = await review(t, three, threeTip, {
    commits: [["a.ts"], ["b.ts"], ["c.ts"]],
    messages: said,
  });
  // A finish reads the tree the way an open page has it.
  await r.follow();
  return r;
};

test("an edit stays on its own commit when another says the same", async (t) => {
  const r = await thrice(t, ["wip", "wip", "three"]);
  await change(r, 1, "wip", "Second");
  assert.deepEqual(await shown(r), ["wip", "Second", "three"]);
  await commitAll(r);
  assert.deepEqual(
    splitSays(r).map((m) => m.trim()),
    ["wip", "Second", "three"],
  );
  assert.deepEqual((await messages(r)).edits, []);
});

test("a written message is done with: no leftover, no flip back, no second copy", async (t) => {
  const swapped = await thrice(t, ["A", "B", "three"]);
  await change(swapped, 0, "A", "B");
  await change(swapped, 1, "B", "A");
  await commitAll(swapped);
  assert.deepEqual(
    splitSays(swapped).map((m) => m.trim()),
    ["B", "A", "three"],
  );
  assert.deepEqual((await messages(swapped)).edits, []);
  await change(swapped, 2, "three", "Third");
  await commitAll(swapped);
  assert.deepEqual(
    splitSays(swapped).map((m) => m.trim()),
    ["B", "A", "Third"],
  );

  const twin = await thrice(t, ["wip", "wip", "three"]);
  await change(twin, 0, "wip", "Mine");
  await commitAll(twin);
  await change(twin, 2, "three", "Third");
  await commitAll(twin);
  assert.deepEqual(
    splitSays(twin).map((m) => m.trim()),
    ["Mine", "wip", "Third"],
  );

  // A message and a fix of the same commit leave nothing behind either.
  const fixed = await thrice(t, ["one", "two", "three"]);
  fixed.repo.write("b.ts", "export const b = 2;\n");
  await drafted(fixed, ["b.ts"]);
  await change(fixed, 1, "two", "Count to two");
  await commitAll(fixed);
  assert.deepEqual((await messages(fixed)).edits, []);
});

/** Three comments, the first resolved. */
async function commented(r: Review): Promise<void> {
  for (const body of ["One?", "Two?", "Three?"]) {
    const where = { anchor: { kind: "plan" }, context: { commitMessage: "", path: null } };
    const made = await post(r, "api/comments", { ...where, body, kind: "question" });
    const { id } = JSON.parse(await made.text());
    if (body === "One?") await post(r, "api/resolved", { comment: id, resolved: true });
  }
}

/**
 * The version on the page, and what the open review still holds as a swap keeps it: the comments
 * carried onto this version and the threads resolved.
 */
async function openReview(r: Review): Promise<[number, number, number]> {
  const state = JSON.parse((await r.state()).text);
  return [state.version, state.carried.length, state.resolved.length];
}

/** Waits for a server started afresh to have its sessions back. */
async function back(r: Review): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (
    !(await fetch(`${r.url}api/state`).then(
      (a) => a.ok,
      () => false,
    ))
  ) {
    assert.ok(Date.now() < deadline, "the server did not come back");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("an apply with no server running leaves the open review open", async (t) => {
  const r = await thrice(t, ["one", "two", "three"]);
  await commented(r);
  const [said] = JSON.parse((await r.state()).text).comments;
  await post(r, "api/excluded", { comment: said.id, excluded: true });
  process.kill(r.server().pid, "SIGKILL");
  const plan = JSON.parse(readFileSync(join(r.dir, "plans/v1.json"), "utf8"));
  const commits = plan.commits.toReversed();
  writeFileSync(join(r.dir, "draft.json"), JSON.stringify({ ...plan, commits, responses: [] }));
  assert.equal(r.run("apply").code, 0);
  // The first call after it, which starts a server while holding the session's lock.
  const reviewed = r.run("--no-open", "--wait", "0");
  assert.equal(reviewed.code, 0, reviewed.out);
  await back(r);
  assert.deepEqual(await openReview(r), [2, 3, 1]);
  const { excluded } = JSON.parse((await r.state()).text);
  assert.equal(excluded.comments.length, 1);
});

test("a server killed between the new plan and the page does not block Commit for good", async (t) => {
  const r = await thrice(t, ["one", "two", "three"]);
  await commented(r);
  await change(r, 0, "one", "First");
  const view = await messages(r);
  const plans = join(r.dir, "plans");
  const killed = new Promise<void>((resolve) => {
    const watch = watchFolder(plans, (_event, name) => {
      if (name !== "v2.json" || !existsSync(join(plans, name))) return;
      watch.close();
      resolve(r.crash());
    });
  });
  await post(r, "api/finish", {
    content: 0,
    messages: view.rev,
    include: [],
    leaveOut: [],
    loose: null,
  });
  await killed;
  // The agent comes back, as it would after any stop, and a page is open on the new server.
  r.run("--no-open", "--wait", "0");
  await back(r);
  await r.follow();
  assert.deepEqual(
    await openReview(r),
    [2, 3, 1],
    "the open review did not follow the newest plan",
  );
  assert.deepEqual((await messages(r)).edits, []);
  await change(r, 2, "three", "Third");
  await commitAll(r);
  assert.deepEqual(
    splitSays(r).map((m) => m.trim()),
    ["First", "two", "Third"],
  );
});

test("every trailer git itself reads in a message survives a rewrite", () => {
  const footers = [
    "Signed-off-by: A <a@b>\nCo-authored-by: B <b@b>",
    "(cherry picked from commit 0123456789012345678901234567890123456789)\nSigned-off-by: A <a@b>",
    "Change-Id: I0123456789\nReviewed-on: https://review.example/1",
    "Acked-by: A <a@b>\nsome tool wrote this line\nSigned-off-by: B <b@b>",
    "Fixes: #12\nRefs: ABC-9",
    "Jira: ABC-12\nTicket: 4",
  ];
  for (const footer of footers) {
    const current = `Change it\n\nBody.\n\n${footer}`;
    const read = execFileSync("git", ["interpret-trailers", "--parse"], {
      input: `${current}\n`,
      encoding: "utf8",
    });
    const made = message(rewriteOf("Say it again\n\nIn other words.", current));
    assert.ok(read.trim() !== "", footer);
    for (const line of read.trim().split("\n")) assert.ok(made.includes(line), `${line}\n${made}`);
  }
});

test("trailers, references and the writing of other scripts come through", () => {
  const rewrite = (current: string, raw = "Say it again\n\nIn other words.") =>
    message(rewriteOf(raw, current));
  const picked = [
    "Fix it",
    "",
    "Body.",
    "",
    "(cherry picked from commit 0123456789012345678901234567890123456789)",
    "Signed-off-by: A <a@b>",
    "Co-Authored-By: B <b@b>",
  ].join("\n");
  assert.equal(rewrite(picked).split("\n\n").at(-1), picked.split("\n\n").at(-1));
  const breaking =
    "Change it\n\nBody.\n\nBREAKING CHANGE: the old flag is gone\nand so is its alias.\nSigned-off-by: A <a@b>";
  assert.ok(rewrite(breaking).endsWith(breaking.split("\n\n").at(-1) ?? ""), rewrite(breaking));
  // Prose stays prose, on both sides.
  for (const footer of ["Bug: 1234\nChange-Id: I1", "Release-note: none", "Cc: bob@example.com"]) {
    const made = rewrite(`Change it\n\nBody.\n\n${footer}`);
    assert.equal(made, `Say it again\n\nIn other words.\n\n${footer}`);
  }
  for (const last of [
    "Fix: the retry loop.",
    "Fixes: the retry loop.",
    "Ref: see the notes.",
    "Cc: nobody in particular.",
    "Resolved: it was a race.",
    "Fixes the crash in #12 where two writers raced.",
    "Why: two writers raced and lost data.",
    "Trade-off: it holds more in memory.",
    "Follow-up: drop the old path.",
    "Side-effect: the log says it twice.",
    "Bug: the retry loop never ends.",
    "Issue: two writers race.",
    "Link: the writer holds the lock.",
    "Reverts commit 1a2b3c4d5e6f.",
  ]) {
    const made = rewrite("Guard it\n\nBody.", `Guard the writer\n\nBody said again.\n\n${last}`);
    assert.ok(made.includes(last), made);
  }
  for (const line of ["This reverts commit 1a2b3c4d5e6f7a8b.", "Reverts: 1a2b3c4d"]) {
    assert.equal(
      rewrite(`Revert "Add cache"\n\n${line}`),
      `Say it again\n\nIn other words.\n\n${line}`,
    );
  }
  for (const look of ["Use #333333 for text", "Hash with (SHA-256)", "Read UTF-8 (UTF-8)"]) {
    assert.ok(!rewrite(`${look}\n\nBody.`).includes("Refs:"), look);
  }
  const keyed = rewrite("[ABC-12] guard it\n\nBody.\n\nRefs: ABC-12");
  assert.equal(keyed.match(/Refs: ABC-12/g)?.length, 1, keyed);
  assert.match(keyed, /^\[ABC-12\] /);
  assert.equal(
    rewrite("Guard it\n\nSee https://github.com/o/r/issues/7 for why."),
    "Say it again\n\nIn other words.\n\nRefs: https://github.com/o/r/issues/7",
  );

  for (const typed of ["Add the 👩‍💻 reviewer", "می‌شود", "‏تست‌ها"]) {
    assert.ok("message" in handEdit(typed), JSON.stringify(typed));
  }
  assert.match(rewrite("x\n\ny", "Add the 👩‍💻 reviewer"), /👩‍💻/);
  assert.match(rewrite("x\n\ny", "Fix می‌شود"), /می‌شود/);
  assert.ok("problem" in rewriteOf("Hide‌ this‍", "x"));
  assert.ok("problem" in handEdit("Turn ‮ this"));
});

test("words that were written are never called words with no commit", async (t) => {
  // The commit's only file is renamed: Commit still says which commit is which.
  const work = { ...three, "a.ts": fixedA, "new.ts": "export const n = 1;\nexport const m = 2;\n" };
  const options = { commits: [["new.ts"], ["a.ts"]], messages: ["one", "two"] };
  const renamed = await review(t, three, work, options);
  await renamed.follow();
  await change(renamed, 0, "one", "Renamed it");
  renamed.repo.git("mv", "new.ts", "newer.ts");
  await drafted(renamed, ["newer.ts"]);
  const view = await messages(renamed);
  const draft = await drafted(renamed, ["newer.ts"]);
  await press(renamed, draft, { messages: view.rev, loose: { into: 0 } });
  assert.equal((await ended(renamed)).state, "done");
  assert.deepEqual((await messages(renamed)).edits, []);

  // A server killed during a Commit of a fix and a message: the next one finds them written.
  const r = await thrice(t, ["one", "two", "three"]);
  await change(r, 0, "one", "Reworded and fixed");
  r.repo.write("a.ts", "export const a = 3;\n");
  const fix = await drafted(r, ["a.ts"]);
  const plans = join(r.dir, "plans");
  const killed = new Promise<void>((resolve) => {
    const watch = watchFolder(plans, (_event, name) => {
      if (name !== "v2.json" || !existsSync(join(plans, name))) return;
      watch.close();
      resolve(r.crash());
    });
  });
  await press(r, fix, { messages: (await messages(r)).rev });
  await killed;
  await back(r);
  r.run("--no-open", "--wait", "0");
  await r.follow();
  assert.deepEqual((await messages(r)).edits, []);
});

test("an edit stays on a one-hunk commit whose line or context changed", async (t) => {
  const ten = (fifth: string) =>
    Array.from({ length: 10 }, (_, i) => `export const v${i} = ${i === 4 ? fifth : i};\n`).join("");
  const base = { "a.ts": ten("4").replaceAll("export ", ""), "b.ts": "export const b = 0;\n" };
  const work = { "a.ts": ten("4"), "b.ts": "export const b = 1;\n" };
  const r = await review(t, base, work, { commits: [["a.ts"], ["b.ts"]] });
  await change(r, 0, "commit 1", "Mine");
  // With no page open there is no draft to follow: the new plan's hunk has another name.
  r.repo.write("a.ts", ten("44"));
  r.repo.git("commit", "-qam", "change one line");
  assert.equal(r.run("extract", "--base", "main").code, 0);
  const diff = await loadDiff(r.repo.dir, "main", "feat");
  const by = (path: string) => [...diff.units.values()].filter((u) => u.path === path);
  const commits = ["a.ts", "b.ts"].map((path, i) => ({
    message: `commit ${i + 1}`,
    units: by(path).map((u) => u.id),
  }));
  const plan = JSON.parse(readFileSync(join(r.dir, "plans/v1.json"), "utf8"));
  const next = { ...plan, base: diff.base, tip: diff.tip, commits, responses: [] };
  writeFileSync(join(r.dir, "draft.json"), JSON.stringify(next));
  assert.equal(r.run("apply").code, 0);
  assert.deepEqual(
    (await messages(r)).edits.map((e) => [e.commit, e.now]),
    [[0, "Mine"]],
  );
});

test("a plan arriving while the draft is paused takes no message off its commit", async (t) => {
  const r = await thrice(t, ["one", "two", "three"]);
  await change(r, 0, "one", "First");
  // The branch is left before the page's first read of the tree, which shows the plan's commits.
  r.repo.git("checkout", "--quiet", "main");
  await r.follow();
  const paused = async () => JSON.parse((await r.state()).text).draft;
  const deadline = Date.now() + 10_000;
  while ((await paused())?.state !== "paused") {
    assert.ok(Date.now() < deadline, "the draft never paused");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal((await paused()).commits.length, 3);
  assert.deepEqual(
    (await messages(r)).edits.map((e) => [e.commit, e.now]),
    [[0, "First"]],
  );
});

test("a line naming many issues and ending in words is read at once", () => {
  // In a process of its own: a pattern that runs away cannot be stopped from inside one.
  const code = `
    import { rewriteOf, splitTrailers } from ${JSON.stringify(new URL("../src/message-text.ts", import.meta.url).href)};
    const many = (n, piece, between) => Array.from({ length: n }, (_, i) => piece + i).join(between);
    const hostile = [
      "Fixes " + many(400, "#", " ") + " in one go",
      "Refs: " + many(400, "https://x/", ",") + " and then words",
      "Fixes " + "#1".repeat(4000) + " x",
      "Cc: " + "a@".repeat(8000) + " x",
      "Cc: <" + "a@".repeat(8000),
      "Refs: " + "\\n".repeat(8000) + "x",
      "a.".repeat(8000),
      "http://x/" + "-".repeat(20000),
    ];
    for (const line of hostile) {
      const message = "Title\\n\\n" + line;
      splitTrailers(message);
      rewriteOf("Other words", message);
    }
  `;
  const read = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    timeout: 5_000,
    encoding: "utf8",
  });
  assert.equal(read.status, 0, read.signal ?? read.stderr);
});

test("fifteen hundred issue links joined by commas are read as links", () => {
  const links = Array.from({ length: 1500 }, (_, i) => `https://e.x/o/r/issues/${i}`);
  const made = rewriteOf("New title\n\nWhy.", `T\n\nThe links are ${links.join(",")} here.`);
  assert.ok("message" in made, JSON.stringify(made));
  assert.match(made.message, /Refs: https:\/\/e\.x\/o\/r\/issues\/0, https/);
});
