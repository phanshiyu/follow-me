import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { aComment, aState, HUNK } from "../test/factories.ts";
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

test("notes that would overlap stack in reading order, and the hunk grows to hold them", async () => {
  await renderReview(aState({ comments: [aComment(), second] }));
  await expect.poll(() => noteOf("c_bbbbbb").dataset["placed"]).toBe("");
  await settled();
  const first = box(noteOf("c_aaaaaa"));
  const next = box(noteOf("c_bbbbbb"));
  expect(next.top).toBeGreaterThanOrEqual(first.bottom + 7);
  const block = rows().element().closest("[data-margin-block]");
  if (block === null) throw new Error("no block");
  expect(box(block).bottom).toBeGreaterThanOrEqual(next.bottom - 1);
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
  await page.getByRole("checkbox", { name: "Viewed commit 1" }).click();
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
