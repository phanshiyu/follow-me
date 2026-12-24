import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  aComment,
  aCoverage,
  aLongTalk,
  aReply,
  aState,
  aWideTable,
  HUNK,
} from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";

afterEach(async () => {
  await page.viewport(1280, 900);
});

/** Commit 2's rows, where the threads are. */
const rows = () =>
  page
    .getByRole("region", { name: "Guard add" })
    .getByRole("listbox", { name: "Rows of src/lib.js" });

function rowAt(index: number): HTMLElement {
  const row = rows().element().querySelector<HTMLElement>(`[data-row="${index}"]`);
  if (row === null) throw new Error(`no row ${index}`);
  return row;
}

function noteOf(thread: string): HTMLElement {
  const card = document.querySelector(`[data-thread-id="${thread}"]`);
  const note = card?.closest<HTMLElement>("[data-note]");
  if (note === null || note === undefined) throw new Error(`no note for ${thread}`);
  return note;
}

const box = (el: Element) => el.getBoundingClientRect();

/** Waits for the engine's pass, which runs before the next paint or on the next frame. */
async function settled(): Promise<void> {
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
}

// JSON.parse is the brand-free way to build branded ids, as the factories do.
const second = aComment({
  id: JSON.parse('"c_bbbbbb"'),
  anchor: {
    kind: "hunk",
    unit: JSON.parse(JSON.stringify(HUNK)),
    commit: 1,
    changes: [3],
    offsets: [4],
  },
  body: "And b?",
});

test("a thread sits in the margin, level with its row and right of the code", async () => {
  await renderReview(aState({ comments: [aComment()] }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["placed"]).toBe("");
  await settled();
  const note = noteOf("c_aaaaaa");
  expect(note.dataset["note"]).toBe("margin");
  expect(Math.abs(box(note).top - box(rowAt(3)).top)).toBeLessThan(1.5);
  expect(box(note).left).toBeGreaterThan(box(rows().element()).right);
  // The code stays one block: the row after the thread's comes right under it.
  expect(Math.abs(box(rowAt(4)).top - box(rowAt(3)).bottom)).toBeLessThan(1);
  // And a leader joins them.
  expect(document.querySelectorAll("[data-leaders] path").length).toBeGreaterThan(0);
});

test("notes that would overlap stack in reading order, and the commit grows to hold them", async () => {
  await renderReview(aState({ comments: [aComment(), second] }));
  await expect.poll(() => noteOf("c_bbbbbb").dataset["placed"]).toBe("");
  await settled();
  const first = box(noteOf("c_aaaaaa"));
  const next = box(noteOf("c_bbbbbb"));
  expect(next.top).toBeGreaterThanOrEqual(first.bottom + 7);
  const commit = rows().element().closest("[data-manuscript]");
  if (commit === null) throw new Error("no manuscript");
  expect(box(commit).bottom).toBeGreaterThanOrEqual(next.bottom - 1);
});

test("hovering a note lights its rows, and hovering a row lights its note", async () => {
  await renderReview(aState({ comments: [aComment()] }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["placed"]).toBe("");
  await userEvent.hover(page.getByRole("article", { name: "Question thread" }));
  await expect.poll(() => rowAt(3).dataset["lit"]).toBe("");
  expect(document.querySelector("[data-leaders] path[data-lit]")).not.toBeNull();
  await userEvent.hover(rows().getByRole("option").nth(0));
  await expect.poll(() => rowAt(3).dataset["lit"]).toBeUndefined();
  await userEvent.hover(rows().getByRole("option", { name: /assertNumber\(a\)/ }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["lit"]).toBe("");
});

test("a note that arrives while the page is open takes its place without overlapping", async () => {
  const { server } = await renderReview(aState({ comments: [aComment()] }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["placed"]).toBe("");
  server.push({ type: "comment", comment: second });
  await expect.poll(() => document.querySelector('[data-thread-id="c_bbbbbb"]')).not.toBeNull();
  await settled();
  expect(box(noteOf("c_bbbbbb")).top).toBeGreaterThanOrEqual(box(noteOf("c_aaaaaa")).bottom + 7);
});

test("notes follow their rows when the page resizes", async () => {
  await renderReview(aState({ comments: [aComment()] }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["placed"]).toBe("");
  await page.viewport(1600, 900);
  await settled();
  await settled();
  expect(Math.abs(box(noteOf("c_aaaaaa")).top - box(rowAt(3)).top)).toBeLessThan(1.5);
  expect(box(noteOf("c_aaaaaa")).left).toBeGreaterThan(box(rows().element()).right);
});

test("below the breakpoint notes fall back inline, under their row", async () => {
  await page.viewport(1024, 900);
  await renderReview(aState({ comments: [aComment()] }));
  const note = noteOf("c_aaaaaa");
  expect(note.dataset["note"]).toBe("inline");
  expect(getComputedStyle(note).position).not.toBe("absolute");
  expect(box(note).top).toBeGreaterThanOrEqual(box(rowAt(3)).bottom - 1);
  expect(box(rowAt(4)).top).toBeGreaterThanOrEqual(box(note).bottom - 1);
});

test("opening the index narrows the page below the breakpoint and brings notes inline", async () => {
  // At 1200px the index starts closed, and a page without it has room for the margin.
  await page.viewport(1200, 900);
  await renderReview(aState({ comments: [aComment()] }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["placed"]).toBe("");
  await page.getByRole("button", { name: "Show index" }).click();
  await expect.poll(() => noteOf("c_aaaaaa").dataset["note"]).toBe("inline");
  expect(noteOf("c_aaaaaa").style.top).toBe("");
  expect(box(noteOf("c_aaaaaa")).top).toBeGreaterThanOrEqual(box(rowAt(3)).bottom - 1);
  await page.getByRole("button", { name: "Hide index" }).click();
  await expect.poll(() => noteOf("c_aaaaaa").dataset["note"]).toBe("margin");
  await settled();
  expect(Math.abs(box(noteOf("c_aaaaaa")).top - box(rowAt(3)).top)).toBeLessThan(1.5);
});

test("when an earlier commit folds away as Viewed, notes below stay level with their rows", async () => {
  await renderReview(aState({ comments: [aComment()] }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["placed"]).toBe("");
  await page.getByRole("checkbox", { name: "Read commit 1" }).click();
  await settled();
  await settled();
  expect(Math.abs(box(noteOf("c_aaaaaa")).top - box(rowAt(3)).top)).toBeLessThan(1.5);
});

test("a chapter with nothing beside its code gives the code the full width", async () => {
  await renderReview(aState({ comments: [aComment()] }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["placed"]).toBe("");
  const modes = [...document.querySelectorAll<HTMLElement>("[data-manuscript]")].map(
    (m) => m.dataset["manuscript"],
  );
  // Commit 1 says nothing beside its code; commit 2 has the thread.
  expect(modes).toEqual(["inline", "margin"]);
});

function replyTo(thread: string, id: string, body: string, author: "agent" | "reviewer" = "agent") {
  return {
    type: "reply" as const,
    commentId: JSON.parse(`"${thread}"`),
    reply: aReply({ id: JSON.parse(`"${id}"`), author, body, createdAt: new Date().toISOString() }),
  };
}

function cardOf(thread: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(`[data-thread-id="${thread}"]`);
  if (card === null) throw new Error(`no card for ${thread}`);
  return card;
}

/** The frame a table scrolls in, after checking its whole width can be reached. */
async function reachable(thread: string): Promise<HTMLElement> {
  const frame = cardOf(thread).querySelector<HTMLElement>("[data-scroll]");
  if (frame === null) throw new Error(`no table frame in ${thread}`);
  expect(getComputedStyle(frame).overflowX).toBe("auto");
  // The frame is inside the card and the card inside the commit, so nothing is cut off.
  const card = box(cardOf(thread));
  const commit = frame.closest("[data-manuscript]");
  if (commit === null) throw new Error("no manuscript");
  expect(box(frame).right).toBeLessThanOrEqual(card.right + 0.5);
  expect(card.right).toBeLessThanOrEqual(box(commit).right + 0.5);
  frame.scrollLeft = frame.scrollWidth;
  const last = [...frame.querySelectorAll("th")].at(-1);
  if (last === undefined) throw new Error("no header");
  await expect.poll(() => box(last).right - box(frame).right).toBeLessThanOrEqual(1);
  return frame;
}

test("a capped thread keeps the notes after it clear, also once a reply arrives", async () => {
  const long = aComment({ replies: aLongTalk(10) });
  const { server } = await renderReview(aState({ comments: [long, second] }));
  await expect.poll(() => noteOf("c_bbbbbb").dataset["placed"]).toBe("");
  await settled();
  const cap = window.innerHeight * 0.6 + 200;
  expect(box(noteOf("c_aaaaaa")).height).toBeLessThan(cap);
  expect(box(noteOf("c_bbbbbb")).top).toBeGreaterThanOrEqual(box(noteOf("c_aaaaaa")).bottom + 7);

  server.push(replyTo("c_aaaaaa", "r_newest", "Another long answer. ".repeat(30)));
  await expect.poll(() => cardOf("c_aaaaaa").textContent).toContain("Another long answer.");
  await settled();
  await settled();
  expect(box(noteOf("c_aaaaaa")).height).toBeLessThan(cap);
  expect(box(noteOf("c_bbbbbb")).top).toBeGreaterThanOrEqual(box(noteOf("c_aaaaaa")).bottom + 7);
  const commit = rows().element().closest("[data-manuscript]");
  if (commit === null) throw new Error("no manuscript");
  expect(box(commit).bottom).toBeGreaterThanOrEqual(box(noteOf("c_bbbbbb")).bottom - 1);
});

test("an answer holding a table takes its thread out of the margin, full width under its rows", async () => {
  const { server } = await renderReview(aState({ comments: [aComment(), second] }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["placed"]).toBe("");
  server.push(replyTo("c_aaaaaa", "r_table1", `Where each setting lives:\n\n${aWideTable()}`));
  await expect.poll(() => cardOf("c_aaaaaa").closest("[data-drawn]")).not.toBeNull();
  expect(cardOf("c_aaaaaa").closest("[data-note]")).toBeNull();
  // Wider than any margin note, and under the rows it is about.
  expect(box(cardOf("c_aaaaaa")).width).toBeGreaterThan(500);
  expect(box(cardOf("c_aaaaaa")).top).toBeGreaterThanOrEqual(box(rowAt(3)).bottom - 1);
  await reachable("c_aaaaaa");
  // The note left behind in the margin still sits clear of it.
  await settled();
  await settled();
  clear(cardOf("c_aaaaaa"), noteOf("c_bbbbbb"));
});

/** What a thread that breaks out sits in, which in margin mode spans the text column and the margin. */
function spanOf(thread: string): HTMLElement {
  const span = cardOf(thread).closest<HTMLElement>("[data-span]");
  if (span === null) throw new Error(`${thread} does not span`);
  return span;
}

/** A note never shares a line of the page with a thread that spans the margin. */
function clear(wide: Element, note: Element): void {
  const w = box(wide);
  const n = box(note);
  expect(
    n.bottom <= w.top + 0.5 || n.top >= w.bottom - 0.5,
    `note ${n.top}-${n.bottom} overlaps ${w.top}-${w.bottom}`,
  ).toBe(true);
}

const wideThread = aComment({
  id: JSON.parse('"c_wwwwww"'),
  replies: [
    aReply({ id: JSON.parse('"r_table1"'), body: `Where each setting lives:\n\n${aWideTable()}` }),
  ],
});

test("a thread that breaks out spans the text column and the margin beside it", async () => {
  await renderReview(aState({ comments: [aComment(), wideThread, second] }));
  await expect.poll(() => noteOf("c_bbbbbb").dataset["placed"]).toBe("");
  await settled();
  const manuscript = rows().element().closest("[data-manuscript]");
  if (manuscript === null) throw new Error("no manuscript");
  expect(manuscript.getAttribute("data-manuscript")).toBe("margin");
  const card = box(cardOf("c_wwwwww"));
  // From the code's left edge to the margin's right edge, inset as a drawn thread is.
  expect(card.left).toBeLessThanOrEqual(box(rows().element()).left + 9);
  expect(card.right).toBeGreaterThanOrEqual(box(noteOf("c_bbbbbb")).right - 9);
  expect(card.right).toBeLessThanOrEqual(box(manuscript).right + 0.5);
  // Every column of its table can still be reached.
  await reachable("c_wwwwww");
});

test("margin notes before and after a thread that spans stay clear of it, also as it grows", async () => {
  const { server } = await renderReview(aState({ comments: [aComment(), wideThread, second] }));
  await expect.poll(() => noteOf("c_bbbbbb").dataset["placed"]).toBe("");
  await settled();
  await settled();
  expect(spanOf("c_wwwwww").dataset["span"]).toBe("margin");
  const wide = cardOf("c_wwwwww");
  // The note on the row above runs past it, so the spanning thread moves down out of its way.
  clear(wide, noteOf("c_aaaaaa"));
  expect(box(noteOf("c_aaaaaa")).bottom).toBeLessThanOrEqual(box(wide).top + 0.5);
  // The note on the row after it starts below it, and the row it is about moves with it.
  clear(wide, noteOf("c_bbbbbb"));
  expect(box(noteOf("c_bbbbbb")).top).toBeGreaterThanOrEqual(box(wide).bottom - 0.5);
  expect(Math.abs(box(noteOf("c_bbbbbb")).top - box(rowAt(4)).top)).toBeLessThan(1.5);

  // A reply grows the spanning thread; one grows the note above it.
  server.push(
    replyTo("c_wwwwww", "r_table2", `And the rest:\n\n${aWideTable()}\n\n${aWideTable()}`),
  );
  server.push(replyTo("c_aaaaaa", "r_long1", "A longer answer than before. ".repeat(20)));
  await expect.poll(() => cardOf("c_wwwwww").textContent).toContain("And the rest:");
  await expect.poll(() => cardOf("c_aaaaaa").textContent).toContain("A longer answer");
  await settled();
  await settled();
  await settled();
  clear(wide, noteOf("c_aaaaaa"));
  expect(box(noteOf("c_aaaaaa")).bottom).toBeLessThanOrEqual(box(wide).top + 0.5);
  clear(wide, noteOf("c_bbbbbb"));
  expect(box(noteOf("c_bbbbbb")).top).toBeGreaterThanOrEqual(box(wide).bottom - 0.5);
});

test("a thread that spans under the commit message keeps the narration above it clear", async () => {
  const onCommit = aComment({
    id: JSON.parse('"c_mmmmmm"'),
    anchor: { kind: "message", commit: 1 },
    replies: [aReply({ id: JSON.parse('"r_table1"'), body: aWideTable() })],
  });
  await renderReview(aState({ comments: [onCommit, second] }));
  await expect.poll(() => noteOf("c_bbbbbb").dataset["placed"]).toBe("");
  await settled();
  await settled();
  expect(spanOf("c_mmmmmm").dataset["span"]).toBe("margin");
  const wide = cardOf("c_mmmmmm");
  const narration = page
    .getByText("Look at the order of the checks.")
    .element()
    .closest("[data-note]");
  if (narration === null) throw new Error("no narration note");
  expect(narration.getAttribute("data-note")).toBe("margin");
  clear(wide, narration);
  clear(wide, noteOf("c_bbbbbb"));
  expect(box(cardOf("c_mmmmmm")).right).toBeGreaterThanOrEqual(box(noteOf("c_bbbbbb")).right - 9);
});

test("below the breakpoint a thread that breaks out keeps to the text column", async () => {
  await page.viewport(1024, 900);
  await renderReview(aState({ comments: [aComment(), wideThread, second] }));
  await expect.poll(() => document.querySelector('[data-thread-id="c_wwwwww"]')).not.toBeNull();
  expect(document.querySelector('[data-manuscript="margin"]')).toBeNull();
  const listbox = rows().element().getBoundingClientRect();
  expect(box(cardOf("c_wwwwww")).right).toBeLessThanOrEqual(listbox.right + 0.5);
});

test("a table in a thread that stays in the margin scrolls in its own frame, never cut off", async () => {
  // The agent's latest words are plain, so the thread keeps its place in the margin.
  const replies = [
    aReply({ id: JSON.parse('"r_table1"'), body: aWideTable() }),
    aReply({ id: JSON.parse('"r_plain1"'), body: "That covers every setting." }),
  ];
  await renderReview(aState({ comments: [aComment({ replies })] }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["placed"]).toBe("");
  const frame = await reachable("c_aaaaaa");
  expect(frame.tabIndex).toBe(0);
});

test("below the breakpoint a wide table scrolls inside its thread too", async () => {
  await page.viewport(1024, 900);
  const replies = [aReply({ id: JSON.parse('"r_table1"'), body: aWideTable() })];
  await renderReview(aState({ comments: [aComment({ replies })] }));
  expect(document.querySelector('[data-manuscript="margin"]')).toBeNull();
  await reachable("c_aaaaaa");
});

/** Everything set beside or across the page is clear of everything else. */
function noneOverlap(): void {
  const notes = [...document.querySelectorAll<HTMLElement>('[data-note="margin"]')].filter(
    (note) => note.dataset["setInline"] === undefined,
  );
  const spans = [...document.querySelectorAll<HTMLElement>('[data-span="margin"]')];
  notes.forEach((note, i) => {
    for (const span of spans) clear(span, note);
    const before = notes[i - 1];
    if (
      before !== undefined &&
      before.closest("[data-manuscript]") === note.closest("[data-manuscript]")
    )
      expect(box(note).top).toBeGreaterThanOrEqual(box(before).bottom - 0.5);
  });
}

/** No room was ever made above something spanning: it starts right under what comes before it. */
function noGapAbove(): void {
  for (const span of document.querySelectorAll<HTMLElement>('[data-span="margin"]')) {
    let before = span.previousElementSibling;
    while (before instanceof HTMLElement && getComputedStyle(before).position === "absolute")
      before = before.previousElementSibling;
    expect(span.style.paddingTop).toBe("");
    if (before !== null) expect(box(span).top - box(before).bottom).toBeLessThanOrEqual(9);
  }
}

/** A tall margin note on row 3, and under row 4 a reply that spans the page. */
const tallThenWide = () => [
  aComment({
    replies: [
      aReply({ id: JSON.parse('"r_long01"'), body: "A long answer in the margin. ".repeat(14) }),
    ],
  }),
  aComment({ ...second, replies: [aReply({ id: JSON.parse('"r_table1"'), body: aWideTable() })] }),
];

test("a note that would run into a full-width reply is set in line, with no blank code above it", async () => {
  await renderReview(aState({ comments: tallThenWide() }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["setInline"]).toBe("");
  await settled();
  await settled();
  const note = noteOf("c_aaaaaa");
  expect(getComputedStyle(note).position).toBe("static");
  // Under its own row, and the next row right under it.
  expect(box(note).top).toBeGreaterThanOrEqual(box(rowAt(3)).bottom - 1);
  expect(box(note).top - box(rowAt(3)).bottom).toBeLessThan(1);
  expect(box(rowAt(4)).top - box(note).bottom).toBeLessThan(1);
  noneOverlap();
  noGapAbove();
  // No leader reaches across what spans.
  for (const leader of document.querySelectorAll<SVGPathElement>("[data-leaders] path")) {
    if (leader.getAttribute("d") === "") continue;
    for (const span of document.querySelectorAll('[data-span="margin"]')) {
      const line = leader.getBoundingClientRect();
      expect(line.bottom <= box(span).top + 8 || line.top >= box(span).bottom - 8).toBe(true);
    }
  }
});

test("the page stays clear as replies arrive, coverage toggles and the window resizes", async () => {
  const [, wide] = tallThenWide();
  if (wide === undefined) throw new Error("two comments");
  // Nothing spans under row 4 yet: the reply that will is on its way.
  const { server } = await renderReview(
    aState({ comments: [aComment(), { ...wide, replies: [] }] }),
    (s) => {
      s.on("GET", "/api/coverage", () => aCoverage({}));
    },
  );
  await expect.poll(() => noteOf("c_bbbbbb").dataset["placed"]).toBe("");
  const check = async () => {
    await settled();
    await settled();
    await settled();
    noneOverlap();
    noGapAbove();
  };
  await check();
  expect(noteOf("c_aaaaaa").dataset["setInline"]).toBeUndefined();
  server.push(replyTo("c_bbbbbb", "r_table1", aWideTable()));
  // Now something spans just below, and the note above it no longer fits beside the code.
  await expect.poll(() => noteOf("c_aaaaaa").dataset["setInline"]).toBe("");
  await check();
  server.push(replyTo("c_aaaaaa", "r_long01", "A longer answer than before. ".repeat(14)));
  await expect.poll(() => cardOf("c_aaaaaa").textContent).toContain("A longer answer");
  await check();
  await page.getByRole("button", { name: "Hide coverage" }).click();
  await check();
  await page.viewport(1600, 900);
  await check();
  await page.viewport(1280, 900);
  await check();
});

test("placing notes again never moves the reader's page", async () => {
  await renderReview(aState({ comments: tallThenWide() }));
  await expect.poll(() => noteOf("c_aaaaaa").dataset["setInline"]).toBe("");
  await settled();
  // The end of the page is where a commit that shrank for a moment, while its notes are placed
  // again, would leave the reader somewhere else.
  for (const where of [document.documentElement.scrollHeight, rowAt(4).offsetTop + 200]) {
    window.scrollTo(0, where);
    await settled();
    const at = window.scrollY;
    const stays = box(rowAt(5)).top;
    for (let again = 0; again < 3; again += 1) {
      document.fonts.dispatchEvent(new Event("loadingdone"));
      await settled();
    }
    expect(window.scrollY).toBe(at);
    expect(Math.abs(box(rowAt(5)).top - stays)).toBeLessThan(1);
  }
});

test("a capped thread shows its newest drawing whole, with what came before scrolling above it", async () => {
  const drawing = `flowchart TD\n${Array.from({ length: 9 }, (_, i) => `  n${i}[Step ${i}] --> n${i + 1}[Step ${i + 1}]`).join("\n")}`;
  const replies = [
    ...aLongTalk(10),
    aReply({ id: JSON.parse('"r_draw01"'), body: "As a picture:", diagram: drawing }),
  ];
  await renderReview(aState({ comments: [aComment({ replies })] }));
  const card = cardOf("c_aaaaaa");
  await expect
    .poll(() => card.querySelector("[data-diagram-frame] svg[id]"), { timeout: 45_000 })
    .not.toBeNull();
  await settled();
  const figure = card.querySelector("figure");
  if (figure === null) throw new Error("no figure");
  // Outside any scroller, so nothing of it is cut off or faded.
  expect(figure.closest("[role=region]")).toBeNull();
  expect(box(figure).bottom).toBeLessThanOrEqual(box(card).bottom);
  expect(box(figure).height).toBeGreaterThan(window.innerHeight * 0.6);
  const older = card.querySelector<HTMLElement>('[role="region"][aria-label="Conversation"]');
  if (older === null) throw new Error("the older turns do not scroll");
  expect(box(older).height).toBeLessThanOrEqual(window.innerHeight * 0.6 + 1);
  expect(box(older).bottom).toBeLessThanOrEqual(box(figure).top);
}, 60_000);
