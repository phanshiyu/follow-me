import { expect, test } from "vitest";
import { aComment, aReportItem, aState } from "../test/factories.ts";
import {
  isIncluded,
  locationOf,
  markdownOf,
  quoteOf,
  sourceOf,
  splitAnswer,
  splitPicture,
} from "./report.ts";

test("a location names the original branch's lines and the side they are on", () => {
  expect(locationOf(aReportItem())).toBe("src/lib.js:4-5 (new)");
  expect(
    locationOf(aReportItem({ newLine: null, startNewLine: null, oldLine: 12, startOldLine: null })),
  ).toBe("src/lib.js:12 (old)");
  expect(locationOf(aReportItem({ newLine: 7, startNewLine: 7, oldLine: 6 }))).toBe(
    "src/lib.js:7 (new)",
  );
  expect(locationOf(aReportItem({ path: null }))).toBeNull();
});

test("the reviewer's toggle overrides what the server says", () => {
  const item = aReportItem({ excluded: true });
  expect(isIncluded(item, new Map(), "c_aaaaaa")).toBe(false);
  expect(isIncluded(item, new Map([["c_aaaaaa", true]]), "c_aaaaaa")).toBe(true);
  expect(isIncluded(aReportItem(), new Map([["c_aaaaaa", false]]), null)).toBe(true);
});

test("an item finds its comment by id, else by its words", () => {
  const flag = aComment({ kind: undefined, body: "Guard both arguments in one call." });
  const state = aState({ comments: [flag] });
  expect(sourceOf(aReportItem(), state)?.id).toBe("c_aaaaaa");
  expect(sourceOf(aReportItem({ id: "c_zzzzzz" }), state)).toEqual({
    id: "c_zzzzzz",
    comment: null,
  });
  const question = aComment({ id: JSON.parse('"c_qqqqqq"') });
  const asked = aReportItem({
    kind: "question",
    severity: null,
    body: "Why check a before b?\n\n<details><summary>Answer</summary>\n\nBecause.\n\n</details>",
  });
  expect(sourceOf(asked, aState({ comments: [flag, question] }))?.id).toBe("c_qqqqqq");
  expect(splitAnswer(asked.body)).toEqual({ said: "Why check a before b?", answer: "Because." });
});

test("copy all puts each body under its location", () => {
  expect(markdownOf([aReportItem(), aReportItem({ path: null, body: "Overall fine." })])).toBe(
    "**src/lib.js:4-5 (new)**\n\n**major**\n\nGuard both arguments in one call.\n\n---\n\n**General**\n\nOverall fine.\n",
  );
});

test("a quote of this version's rows keeps their diff marks; an earlier one is the snapshot", () => {
  const state = aState({
    comments: [
      aComment({
        anchor: JSON.parse(
          JSON.stringify({
            kind: "hunk",
            unit: "h_7da8387be1bf",
            commit: 1,
            changes: [2],
            offsets: [2, 3],
          }),
        ),
      }),
    ],
  });
  const [said] = state.comments;
  expect(quoteOf(said ?? null, state)).toEqual([
    { at: 2, op: " ", text: "export function add(a, b) {" },
    { at: 3, op: "+", text: "  assertNumber(a);" },
  ]);
  const earlier = aComment({ id: JSON.parse('"c_old000"') });
  expect(quoteOf(earlier, state)).toEqual([{ at: 0, op: " ", text: "  assertNumber(a);" }]);
  expect(quoteOf(null, state)).toEqual([]);
});

test("a drawn answer's picture is read apart from the question, a plain one left whole", () => {
  const drawn = "Draw it.\n\n```mermaid\nsequenceDiagram\n  A->>B: go\n```";
  expect(splitPicture(drawn)).toEqual({
    asked: "Draw it.",
    picture: "```mermaid\nsequenceDiagram\n  A->>B: go\n```",
  });
  expect(splitPicture("Why here?")).toEqual({ asked: "Why here?", picture: null });
});
