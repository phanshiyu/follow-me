import { expect, test } from "vitest";
import { around, onUnfold, unfold } from "./unfold.ts";

test("unfold reaches the shown hunk, and waits for one that is not shown yet", () => {
  const opened: number[] = [];
  const stop = onUnfold(1, "h_a", (row) => opened.push(row));
  unfold(1, "h_a", 7);
  unfold(2, "h_a", 9);
  expect(opened).toEqual([7]);
  stop();
  const later: number[] = [];
  onUnfold(2, "h_a", (row) => later.push(row))();
  expect(later).toEqual([9]);
});

test("around is the row and three either side, never before the first", () => {
  expect(around(10)).toEqual([7, 8, 9, 10, 11, 12, 13]);
  expect(around(1)).toEqual([0, 1, 2, 3, 4]);
});
