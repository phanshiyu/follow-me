import { expect, test } from "vitest";
import { aComment, aCommit } from "../test/factories.ts";
import {
  answersLine,
  continueAt,
  describeEntry,
  firstAnswered,
  groupsOf,
  indexOpenAtStart,
  leftOf,
  type Marks,
  progressOf,
  standingOf,
  unreadByCommit,
} from "./outline.ts";
import type { Notice } from "./unread.ts";

const none: Marks = { viewed: false, open: 0, waiting: 0, unread: 0, undecided: 0, blockers: 0 };

test("commits group by section in document order, and a plan without sections is one list", () => {
  const sectioned = [
    aCommit(0, { section: "story" }),
    aCommit(1, { section: "steps" }),
    aCommit(2, { section: "steps" }),
    aCommit(3, { section: "wiring" }),
  ];
  expect(groupsOf(sectioned).map((g) => [g.section, g.commits.map((c) => c.index)])).toEqual([
    ["story", [0]],
    ["steps", [1, 2]],
    ["wiring", [3]],
  ]);
  const flat = groupsOf([aCommit(0), aCommit(1)]);
  expect(flat).toHaveLength(1);
  expect(flat[0]?.section).toBeNull();
});

test("an entry names its number, title and every mark, counted in words", () => {
  const commit = aCommit(3, { message: "Guard add\n\nbody" });
  expect(describeEntry(commit, none)).toBe("4 · Guard add");
  expect(describeEntry(commit, { ...none, undecided: 1 })).toBe("4 · Guard add · 1 agent concern");
  expect(describeEntry(commit, { ...none, undecided: 2, blockers: 1 })).toBe(
    "4 · Guard add · 2 agent concerns · 1 blocker",
  );
  expect(
    describeEntry(commit, {
      viewed: true,
      open: 2,
      waiting: 1,
      unread: 1,
      undecided: 2,
      blockers: 0,
    }),
  ).toBe("4 · Guard add · viewed · 2 open threads · 1 unread agent reply · 2 agent concerns");
});

test("the progress line counts read commits and open threads across the branch", () => {
  expect(progressOf([{ ...none, viewed: true }, none, none])).toBe("1 of 3 read");
  expect(
    progressOf([
      { ...none, viewed: true, open: 1 },
      { ...none, open: 1 },
    ]),
  ).toBe("1 of 2 read · 2 open threads");
  expect(progressOf([{ ...none, viewed: true }])).toBe("All 1 read");
});

test("the standing at the end adds undecided concerns", () => {
  expect(
    standingOf([
      { ...none, viewed: true, open: 2 },
      { ...none, undecided: 1 },
    ]),
  ).toBe("1 of 2 read · 2 open threads · 1 concern undecided");
  expect(standingOf([{ ...none, viewed: true }])).toBe("All 1 read");
  expect(leftOf([{ ...none, viewed: true, open: 1 }])).toBe("1 open thread");
  expect(leftOf([{ ...none, viewed: true }])).toBe("Nothing left open. Submit when you're ready.");
});

test("unread replies count on the commit their thread sits in; plan notices do not", () => {
  const notice = (key: string, thread: string | null, kind: Notice["kind"] = "reply"): Notice =>
    JSON.parse(JSON.stringify({ key, kind, thread, preview: "" }));
  const where = new Map([
    ["c_aaaaaa", 1],
    ["c_bbbbbb", 1],
  ]);
  const unread = [
    notice("1", "c_aaaaaa"),
    notice("2", "c_bbbbbb", "explain"),
    notice("3", "c_cccccc"),
    notice("4", "c_aaaaaa", "version"),
  ];
  expect([...unreadByCommit(unread, where)]).toEqual([[1, 2]]);
});

test("the index opens by itself on a wide viewport until the reviewer chooses", () => {
  expect(indexOpenAtStart(new Set(), 1280)).toBe(true);
  expect(indexOpenAtStart(new Set(), 1279)).toBe(false);
  expect(indexOpenAtStart(new Set(["closed"]), 1600)).toBe(false);
  expect(indexOpenAtStart(new Set(["open"]), 900)).toBe(true);
});

test("the answers line speaks to one question plainly and counts several", () => {
  expect(answersLine(2, 0, 0)).toBeNull();
  expect(answersLine(2, 1, 1)).toBe("v2 answers your question");
  expect(answersLine(2, 0, 1)).toBeNull();
  expect(answersLine(3, 1, 2)).toBe("v3 answers 1 of your 2 questions");
  expect(answersLine(3, 0, 2)).toBeNull();
});

test("the first answered question is the first asked that the new version answered", () => {
  const ask = (id: string) => aComment({ id: JSON.parse(`"${id}"`) });
  const previous = {
    version: JSON.parse("1"),
    comments: [
      ask("c_aaaaaa"),
      ask("c_bbbbbb"),
      aComment({ id: JSON.parse('"c_cccccc"'), kind: undefined }),
    ],
    responses: [
      { comment: JSON.parse('"c_cccccc"'), status: "answered" as const, note: "" },
      { comment: JSON.parse('"c_bbbbbb"'), status: "answered" as const, note: "" },
      { comment: JSON.parse('"c_aaaaaa"'), status: "deferred" as const, note: "" },
    ],
  };
  expect(firstAnswered(previous)).toBe("c_bbbbbb");
  expect(firstAnswered(null)).toBeNull();
});

test("continue goes to the first commit not viewed, and nowhere once all are", () => {
  expect(continueAt([{ ...none, viewed: true }, none, none])).toBe(1);
  expect(continueAt([{ ...none, viewed: true }])).toBeNull();
});
