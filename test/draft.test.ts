import assert from "node:assert/strict";
import { test } from "node:test";
import { isRepoPath, splitLines } from "../src/diff.ts";
import {
  EVERY_COMMIT,
  isRowId,
  linesAt,
  MAX_FILE_BYTES,
  MAX_FILE_LINES,
  plainRows,
  stepRows,
  storedText,
  unreadable,
} from "../src/draft.ts";
import type { FileRows, RepoPath, Row } from "../src/types.ts";

function path(p: string): RepoPath {
  assert.ok(isRepoPath(p));
  return p;
}

/**
 * A planned file from rows like "0+x": commit 0 adds x; "1-x" removes it; " x" is base. Ids are
 * numbered as planRows numbers them.
 */
function planned(...spec: string[]): FileRows {
  let old = 0;
  let added = 0;
  const rows = spec.map((s): Row => {
    const text = `${s.slice(s.startsWith(" ") ? 1 : 2)}\n`;
    const id = `o${old}`;
    assert.ok(isRowId(id));
    if (s.startsWith(" ")) {
      old++;
      return { op: " ", id, text };
    }
    const commit = Number(s[0]);
    if (s[1] === "-") {
      old++;
      return { op: "-", id, text, commit };
    }
    const own = `a${added++}`;
    assert.ok(isRowId(own));
    return { op: "+", id: own, text, commit };
  });
  return { path: path("f"), rows, nextId: 0 };
}

const show = (file: FileRows) =>
  file.rows.map((r) => `${r.op === " " ? " " : `${r.commit ?? "?"}${r.op}`}${r.text.trimEnd()}`);
const save = (plan: FileRows, ...lines: string[]) =>
  stepRows(plan, plan, splitLines(lines.map((l) => `${l}\n`).join("")));

test("a changed line a commit added is changed in that commit", () => {
  const plan = planned(" a", "0+return 1", "1+return 2", " z");
  assert.deepEqual(show(save(plan, "a", "return 10", "return 2", "z")), [
    " a",
    "0+return 10",
    "1+return 2",
    " z",
  ]);
});

test("a new line joins the commit above it, else below, else the last one in the file", () => {
  const plan = planned(" a", "0+b", " c", " d", " e", " f", " g", "1+h", " i");
  assert.deepEqual(
    show(save(plan, "a", "b", "new", "c", "d", "e", "f", "g", "h", "i"))[2],
    "0+new",
  );
  assert.deepEqual(
    show(save(plan, "new", "a", "b", "c", "d", "e", "f", "g", "h", "i"))[0],
    "0+new",
  );
  const far = planned(" a", " b", " c", " d", " e", " f", " g", "0+h", "1+i");
  assert.deepEqual(show(save(far, "new", "a", "b", "c", "d", "e", "f", "g", "h", "i"))[0], "1+new");
});

test("a line in a file no commit touches is in no commit yet", () => {
  const plain = plainRows(path("f"), ["a\n", "b\n"]);
  assert.deepEqual(show(save(plain, "a", "new", "b")), [" a", "?+new", " b"]);
});

test("replaced lines keep their commits one for one, else go to the latest", () => {
  const plan = planned("0+one();", "1+two();", " z");
  assert.deepEqual(show(save(plan, "one(1);", "two(2);", "z")), ["0+one(1);", "1+two(2);", " z"]);
  assert.deepEqual(show(save(plan, "both();", "z")), ["1+both();", " z"]);
});

test("a line put back to base cancels, and a file back at its planned tip shows the plan", () => {
  const plan = planned(" a", "0-x", "0-y", "0+X", "0+Y", " b");
  assert.deepEqual(show(save(plan, "a", "x", "y", "b")), [" a", " x", " y", " b"]);
  const edited = save(plan, "a", "X", "other", "b");
  const back = stepRows(plan, edited, splitLines("a\nX\nY\nb\n"));
  assert.deepEqual(show(back), show(plan));
});

test("a line keeps its id while it is edited, and a draft line keeps its commit", () => {
  const plan = planned(" a", "0+b", " c", " d", " e", " f", "1+g");
  const first = save(plan, "a", "b", "const x = 1;", "c", "d", "e", "f", "g");
  const line = first.rows[2];
  assert.ok(line?.op === "+");
  // Edited in place after the lines around it changed: the same line, in the same commit.
  const second = stepRows(plan, first, splitLines("a\nc\nconst x = 2;\nd\ne\nf\ng\n"));
  const moved = second.rows.find((r) => r.text === "const x = 2;\n");
  assert.ok(moved?.op === "+");
  assert.equal(moved.commit, 0);
  const third = stepRows(plan, first, splitLines("a\nb\nconst x = 2;\nc\nd\ne\nf\ng\n"));
  assert.equal(third.rows[2]?.id, line.id);
});

test("every commit's content reads off the rows", () => {
  const rows = save(planned(" a", "0-b", "1+c"), "a", "c", "d").rows;
  assert.deepEqual(linesAt(rows, -1), ["a\n", "b\n"]);
  assert.deepEqual(linesAt(rows, 0), ["a\n"]);
  assert.deepEqual(linesAt(rows, EVERY_COMMIT), ["a\n", "c\n", "d\n"]);
});

test("files past a limit or holding NUL are not placed", () => {
  assert.equal(unreadable("a\n"), null);
  assert.equal(unreadable("a\0b"), "binary");
  assert.equal(unreadable("x".repeat(MAX_FILE_BYTES + 1)), "too-big");
  assert.equal(unreadable("\n".repeat(MAX_FILE_LINES + 1)), "too-long");
  const many = Array(MAX_FILE_LINES + 1).fill("\n");
  assert.throws(
    () => stepRows(plainRows(path("f"), []), plainRows(path("f"), []), many),
    RangeError,
  );
  // A file the plan already holds is not edited, so no limit applies to it.
  const long = plainRows(path("f"), many);
  assert.deepEqual(stepRows(long, long, many).rows, long.rows);
});

test("CRLF in a checkout is read back as git stores it", () => {
  assert.equal(storedText("a\r\nb\r\n", "a\n", true), "a\nb\n");
  assert.equal(storedText("a\r\n", "a\r\n", true), "a\r\n");
  assert.equal(storedText("a\r\n", "a\n", false), "a\r\n");
});

test("an id handed out for a save is never handed out again", () => {
  const plan = planned(" a", " b", " c");
  const first = save(plan, "a", "b changed", "c");
  const second = stepRows(plan, first, splitLines("a\nnew\nb changed\nc\n"));
  const id = (file: FileRows) =>
    file.rows.find((r) => r.text === "b changed\n" && r.op === "+")?.id;
  assert.equal(id(second), id(first));
});
