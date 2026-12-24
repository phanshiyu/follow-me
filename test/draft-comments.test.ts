/** Comments on a draft stay with their lines, and the agent's commands read what the page shows. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadDiff } from "../src/git.ts";
import type { CommentPlace, DraftHunk, DraftState } from "../src/types.ts";
import { type Review, review } from "./draft-review.ts";

const base = { "a.js": "one\ntwo\nthree\n" };
const work = { "a.js": "one\nTWO\nthree\nfour\n" };

/** The draft once `wanted` holds for it. */
async function draftOf(r: Review, wanted: (draft: DraftState) => boolean): Promise<DraftState> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const { draft } = await r.state();
    if (draft !== null && wanted(draft)) return draft;
    assert.ok(Date.now() < deadline, JSON.stringify(draft));
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The draft's hunk holding a line, and that line's body index. */
function find(draft: DraftState, text: string): { unit: DraftHunk; at: number } {
  for (const file of draft.files) {
    for (const unit of file.units) {
      const at = unit.body.findIndex((line) => line.text === `${text}\n` && line.op !== "-");
      if (at !== -1) return { unit, at };
    }
  }
  assert.fail(`no line ${text}`);
}

/** Posts a flag on one draft row as the page does, by the ids of the rows it saw. */
async function flag(r: Review, draft: DraftState, text: string): Promise<string> {
  const { unit, at } = find(draft, text);
  const line = unit.body[at];
  const response = await fetch(`${r.url}api/comments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      anchor: {
        kind: "hunk",
        unit: unit.id,
        commit: 0,
        changes: line === undefined || line.op === " " ? [] : [line.change],
        offsets: [at],
        rows: [unit.rows[at]],
        near: [unit.rows[at - 1], unit.rows[at + 1]].filter((id) => id !== undefined),
      },
      context: { commitMessage: "commit 1", path: "a.js", lines: [text] },
      body: "look here",
    }),
  });
  const posted = await response.text();
  assert.equal(response.status, 201, posted);
  return JSON.parse(posted).id;
}

test("a comment follows its line through edits, and moves to a neighbour when it goes", async (t) => {
  const r = await review(t, base, work);
  await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour saved\n");
  const first = await draftOf(r, (d) => JSON.stringify(d.files).includes("four saved"));
  const id = await flag(r, first, "four saved");

  // A line added above moves it; an edit of the line itself is said to have changed it.
  r.repo.write("a.js", "zero\none\nTWO\nthree\nfour saved\n");
  const moved = await draftOf(r, (d) => JSON.stringify(d.files).includes("zero"));
  const pointsAt = (draft: DraftState, place: CommentPlace | undefined) => {
    assert.ok(place, JSON.stringify(draft.places));
    const unit = draft.files.flatMap((f) => f.units).find((u) => u.id === place.unit);
    return unit?.body[place.offsets[0] ?? -1]?.text;
  };
  assert.equal(pointsAt(moved, moved.places?.[id]), "four saved\n");
  assert.equal(moved.places?.[id]?.changed, false);

  r.repo.write("a.js", "zero\none\nTWO\nthree\nfour saved again\n");
  const edited = await draftOf(r, (d) => JSON.stringify(d.files).includes("again"));
  assert.equal(pointsAt(edited, edited.places?.[id]), "four saved again\n");
  assert.equal(edited.places?.[id]?.changed, true);

  r.repo.write("a.js", "zero\none\nTWO\nthree\n");
  const gone = await draftOf(r, (d) => !JSON.stringify(d.files).includes("again"));
  assert.equal(pointsAt(gone, gone.places?.[id]), "three\n");
  assert.equal(gone.places?.[id]?.changed, true);
});

test("a comment sent without row names is still followed", async (t) => {
  const r = await review(t, base, work);
  await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour saved\n");
  const draft = await draftOf(r, (d) => JSON.stringify(d.files).includes("four saved"));
  const { unit, at } = find(draft, "four saved");
  const response = await fetch(`${r.url}api/comments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      anchor: { kind: "hunk", unit: unit.id, commit: 0, changes: [], offsets: [at] },
      context: { commitMessage: "commit 1", path: "a.js", lines: ["four saved"] },
      body: "and here",
    }),
  });
  const { id } = JSON.parse(await response.text());
  r.repo.write("a.js", "zero\none\nTWO\nthree\nfour saved\n");
  const moved = await draftOf(r, (d) => JSON.stringify(d.files).includes("zero"));
  assert.equal(moved.places?.[id]?.changed, false);
});

test("a thread stays on its line when the fix is committed and the page swaps", async (t) => {
  const r = await review(t, base, work);
  await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour saved\n");
  const draft = await draftOf(r, (d) => JSON.stringify(d.files).includes("four saved"));
  await flag(r, draft, "four saved");
  // The line is saved once more after the flag, then committed.
  r.repo.write("a.js", "one\nTWO\nthree\nfour saved twice\n");
  await draftOf(r, (d) => JSON.stringify(d.files).includes("twice"));
  r.repo.git("commit", "--quiet", "--all", "--message", "fix");
  r.run("extract", "--base", "main");
  const diff = await loadDiff(r.repo.dir, "main", "feat");
  const plan = {
    schema: "follow-me/plan@1",
    base: diff.base,
    tip: diff.tip,
    commits: [{ message: "commit 1", units: [...diff.units.keys()] }],
    responses: [],
  };
  writeFileSync(join(r.dir, "draft.json"), JSON.stringify(plan));
  assert.match(r.run("--no-open", "--wait", "0").out, /plan v2/);
  const [carried] = JSON.parse((await r.state()).text).carried;
  assert.equal(carried.newLine, 4);
});

test("show, report and explain read the lines the page shows", async (t) => {
  const r = await review(t, base, work);
  await r.follow();
  r.repo.write("a.js", "zero\none\nTWO\nthree\nfour\nfive\n");
  const draft = await draftOf(r, (d) => JSON.stringify(d.files).includes("five"));
  const id = await flag(r, draft, "five");
  const shown = r.run("show", "a.js:6");
  assert.match(shown.out, /> 6 {2}five/);
  assert.match(r.run("show", id).out, /a\.js:6/);
  assert.match(r.run("report").out, /a\.js:6/);
  const unit = find(draft, "five").unit;
  const said = r.run("explain", "--unit", unit.id, "--body", "see `a.js:6`");
  assert.equal(said.code, 0, said.out);
});

test("a swap that fails leaves every comment as it was", async (t) => {
  const r = await review(t, base, work);
  await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour saved\n");
  const draft = await draftOf(r, (d) => JSON.stringify(d.files).includes("four saved"));
  const id = await flag(r, draft, "four saved");
  // The line changes, so the comment's hunk is one the draft no longer has.
  r.repo.write("a.js", "zero\none\nTWO\nthree\nfour saved\n");
  await draftOf(r, (d) => JSON.stringify(d.files).includes("zero"));
  const held = async () =>
    JSON.parse((await r.state()).text).comments.find((c: { id: string }) => c.id === id);
  const before = await held();
  const swapped = await fetch(`${r.url}api/version`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ version: 2, hash: "not-a-plan-there-is" }),
  });
  assert.equal(swapped.ok, false);
  assert.deepEqual(await held(), before);
});

test("the server names the rows of the lines an agent's words point at", async (t) => {
  const r = await review(t, base, work);
  await r.follow();
  r.repo.write("a.js", "one\nTWO\nthree\nfour saved\n");
  await draftOf(r, (d) => JSON.stringify(d.files).includes("four saved"));
  const said = r.run("explain", "--body", "see `a.js:4`");
  assert.equal(said.code, 0, said.out);
  const [comment] = JSON.parse((await r.state()).text).comments;
  assert.equal(comment.refs[0].rows.length, 1);
});
