import { expect, test } from "vitest";
import {
  aComment,
  aCommit,
  aHunk,
  anOffer,
  aReply,
  aState,
  aWideTable,
  HUNK,
  OFFER,
} from "../test/factories.ts";
import type { Placement } from "./carried.ts";
import {
  acceptance,
  chipText,
  drawCommit,
  drawingLabel,
  drawRows,
  fullWidth,
  hasDiagram,
  hasWideWords,
  openOffers,
  wideAt,
} from "./drawings.ts";
import type { OfferId, Unit, UnitId } from "./wire.ts";

const hunk: UnitId = JSON.parse(`"${HUNK}"`);
const offerId: OfferId = JSON.parse(`"${OFFER}"`);
const onCommit = anOffer();
const onHunk = anOffer({
  id: JSON.parse(`"o_00000002"`),
  label: "Draw add as a sequence",
  unit: hunk,
});
const commit = aCommit(1, { message: "Guard add", offers: [onCommit, onHunk] });
const none = new Set<OfferId>();
const accepted = aComment({
  id: JSON.parse('"c_offer1"'),
  offer: offerId,
  draw: true,
  anchor: { kind: "message", commit: 1 },
});
const units = new Map<UnitId, Unit>([[hunk, aHunk()]]);
const drawing = "flowchart LR\n  a --> b";

test("the chip names the thing to draw after the words the page adds", () => {
  expect(chipText("Draw UploadButton as a state machine")).toBe(
    "Agent can draw: UploadButton as a state machine",
  );
  expect(chipText("The upload flow")).toBe("Agent can draw: The upload flow");
});

test("a commit offer is a chip under the message and a unit offer one above its hunk", () => {
  const state = aState();
  expect(openOffers(commit, null, state, none)).toEqual([onCommit]);
  expect(openOffers(commit, hunk, state, none)).toEqual([onHunk]);
  expect(openOffers(commit, JSON.parse('"h_other"'), state, none)).toEqual([]);
});

test("an offer accepted, on this version or an earlier one, or dismissed, is no chip", () => {
  expect(openOffers(commit, null, aState({ comments: [accepted] }), none)).toEqual([]);
  expect(openOffers(commit, null, aState({ dismissedOffers: [offerId] }), none)).toEqual([]);
  expect(openOffers(commit, null, aState(), new Set([offerId]))).toEqual([]);
  const carried = JSON.parse(
    JSON.stringify({ comment: accepted, version: 1, place: null, changed: false }),
  );
  expect(openOffers(commit, null, aState({ carried: [carried] }), none)).toEqual([]);
});

test("a thread with a diagram is full width, and so is a request with no rows while it waits", () => {
  const question = aComment();
  expect(hasDiagram(question)).toBe(false);
  expect(fullWidth(question, true)).toBe(false);
  const answered = { ...question, replies: [aReply({ diagram: drawing })] };
  expect(hasDiagram(answered)).toBe(true);
  expect(fullWidth(answered, true)).toBe(true);
  expect(hasDiagram(aComment({ author: "agent", diagram: drawing }))).toBe(true);
  const request = aComment({ draw: true, kind: "question", body: "" });
  expect(fullWidth(request, true)).toBe(false);
  expect(fullWidth(request, false)).toBe(true);
});

test("a thread the agent last answered with a table or a long code line is full width", () => {
  const asked = aComment();
  const answer = (body: string, id = "r_answer") =>
    aReply({ id: JSON.parse(`"${id}"`), body: `Here it is.\n\n${body}` });
  const reviewer = aReply({ id: JSON.parse('"r_thanks"'), author: "reviewer", body: "Thanks." });
  const longLine = `\`\`\`ts\nconst sum = ${"assertNumber(a) + ".repeat(4)}b;\n\`\`\``;
  expect(fullWidth({ ...asked, replies: [answer(aWideTable())] }, true)).toBe(true);
  expect(fullWidth({ ...asked, replies: [answer(longLine)] }, true)).toBe(true);
  expect(fullWidth({ ...asked, replies: [answer("```ts\nconst a = 1;\n```")] }, true)).toBe(false);
  // The reviewer answering the table leaves it where it is.
  expect(fullWidth({ ...asked, replies: [answer(aWideTable()), reviewer] }, true)).toBe(true);
  // Only the agent's latest words count: a plain answer after the table goes back to the margin.
  const later = answer("Fixed in the next commit.", "r_later1");
  expect(fullWidth({ ...asked, replies: [answer(aWideTable()), later] }, true)).toBe(false);
  // The reviewer's own table scrolls in place; a thread the agent opened counts its opening.
  expect(fullWidth({ ...asked, body: aWideTable() }, true)).toBe(false);
  expect(fullWidth(aComment({ author: "agent", body: aWideTable() }), true)).toBe(true);
  // A mermaid fence is a diagram, not code: a long line in one is not wide words.
  const fence = `\`\`\`mermaid\nflowchart LR\n  ${"a --> b; ".repeat(10)}\n\`\`\``;
  expect(hasWideWords({ ...asked, replies: [answer(fence)] })).toBe(false);
});

test("the full-width threads of a place are those no row holds", () => {
  const whole = aComment({
    id: JSON.parse('"c_whole1"'),
    draw: true,
    anchor: { kind: "hunk", unit: hunk, commit: 1, changes: null },
  });
  const onRows = aComment({ id: JSON.parse('"c_rows11"'), draw: true });
  const plain = aComment({ id: JSON.parse('"c_plain1"'), anchor: { kind: "message", commit: 1 } });
  const state = aState({ comments: [accepted, whole, onRows, plain] });
  expect(wideAt(commit, null, state, [], units).comments).toEqual([accepted]);
  expect(wideAt(commit, hunk, state, [], units).comments).toEqual([whole]);
  expect(wideAt(aCommit(0), null, state, [], units).comments).toEqual([]);
  const placed: Placement = JSON.parse(
    JSON.stringify({
      comment: { ...plain, replies: [aReply({ diagram: drawing })] },
      carried: { comment: plain, version: 1, unit: null, offsets: null, changed: false },
      kind: "same",
      commit: 1,
      unit: null,
      row: null,
    }),
  );
  expect(wideAt(commit, null, aState(), [placed], units).placed).toEqual([placed]);
  expect(wideAt(commit, hunk, aState(), [placed], units).placed).toEqual([]);
});

test("a request is named for its offer, or as a request", () => {
  expect(drawingLabel(accepted, commit)).toBe("Offer: Draw UploadButton as a state machine");
  expect(drawingLabel(aComment({ draw: true }), commit)).toBe("Diagram request");
  expect(drawingLabel(aComment(), commit)).toBeUndefined();
});

test("accepting asks for a drawing on the message, or on the whole hunk for a unit offer", () => {
  expect(acceptance(onCommit, commit, units)).toEqual({
    kind: "question",
    draw: true,
    offer: OFFER,
    body: "Draw UploadButton as a state machine",
    anchor: { kind: "message", commit: 1 },
    context: { commitMessage: "Guard add", path: null },
  });
  expect(acceptance(onHunk, commit, units)).toEqual({
    kind: "question",
    draw: true,
    offer: "o_00000002",
    body: "Draw add as a sequence",
    anchor: { kind: "hunk", unit: HUNK, commit: 1, changes: null },
    context: { commitMessage: "Guard add", path: "src/lib.js" },
  });
});

test("Draw asks with no words, on the picked rows or on the commit's message", () => {
  const owners = [1, 1, 1, 1];
  expect(drawRows(aHunk(), commit, owners, [4, 3])).toEqual({
    kind: "question",
    draw: true,
    body: "",
    anchor: { kind: "hunk", unit: HUNK, commit: 1, changes: [2, 3], offsets: [3, 4] },
    context: {
      commitMessage: "Guard add",
      path: "src/lib.js",
      lines: ["  assertNumber(a);", "  assertNumber(b);"],
    },
  });
  expect(drawCommit(commit)).toEqual({
    kind: "question",
    draw: true,
    body: "",
    anchor: { kind: "message", commit: 1 },
    context: { commitMessage: "Guard add", path: null },
  });
});
