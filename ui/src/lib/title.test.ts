import { expect, test } from "vitest";
import { chipOf, conventional } from "./title.ts";

test("conventional reads a commit title apart into type, scope and words", () => {
  const feat = conventional("feat(limit): refuse requests over a per-client token bucket");
  expect(feat).toEqual({
    type: "feat",
    scope: "limit",
    breaking: false,
    rest: "refuse requests over a per-client token bucket",
  });
  expect(feat === null ? null : chipOf(feat)).toBe("feat · limit");
  const chore = conventional("chore!: drop Node 20");
  expect(chore === null ? null : chipOf(chore)).toBe("chore!");
});

test("a title that is not a conventional commit stays whole", () => {
  expect(conventional("Guard add")).toBeNull();
  expect(conventional("Fix: capitalised types are prose")).toBeNull();
  expect(conventional("note:no space after the colon")).toBeNull();
});
