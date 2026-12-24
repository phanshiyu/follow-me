import assert from "node:assert/strict";
import { test } from "node:test";
import { type LineEdit, lineDiff, MAX_EDITS } from "../src/linediff.ts";

/** What the script turns a into, checking that it walks both files in order. */
function replay(a: readonly string[], b: readonly string[], edits: readonly LineEdit[]): string[] {
  let i = 0;
  let j = 0;
  const out: string[] = [];
  for (const edit of edits) {
    if (edit.op !== "ins") assert.equal(edit.a, i);
    if (edit.op !== "del") assert.equal(edit.b, j);
    if (edit.op === "eq") assert.equal(a[edit.a], b[edit.b]);
    if (edit.op !== "del") out.push(b[edit.b] ?? "");
    if (edit.op !== "ins") i++;
    if (edit.op !== "del") j++;
  }
  assert.equal(i, a.length);
  assert.equal(j, b.length);
  return out;
}

/** The length of the longest common subsequence, the slow way. */
function common(a: readonly string[], b: readonly string[]): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const line of a) {
    const next = [0];
    for (const [j, other] of b.entries()) {
      next.push(line === other ? (row[j] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

test("random files diff to a script that is correct and as short as it can be", () => {
  let seed = 5;
  const below = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const file = () => Array.from({ length: below(24) }, () => ["}", "", "a", "b"][below(4)] ?? "");
  for (let run = 0; run < 3000; run++) {
    const a = file();
    const b = file();
    const edits = lineDiff(a, b);
    assert.deepEqual(replay(a, b, edits), b);
    assert.equal(edits.filter((e) => e.op === "eq").length, common(a, b));
  }
});

test("files too different to search are replaced between their common ends", () => {
  const lines = (tag: string) => Array.from({ length: MAX_EDITS }, (_, i) => `${tag}${i}`);
  const a = ["first", ...lines("a"), "last"];
  const b = ["first", ...lines("b"), "last"];
  const edits = lineDiff(a, b);
  assert.deepEqual(replay(a, b, edits), b);
  assert.equal(edits.filter((e) => e.op === "eq").length, 2);
});
