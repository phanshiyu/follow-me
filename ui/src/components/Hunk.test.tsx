import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { aCommit, aHunk, aState } from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";

const guards = () => page.getByRole("listbox", { name: "Rows of src/lib.js" }).nth(1);
const row = (name: RegExp) => guards().getByRole("option", { name });

async function dragGutter(from: RegExp, to: RegExp) {
  const start = row(from).element().getBoundingClientRect();
  const end = row(to).element().getBoundingClientRect();
  // The gutter is the first 40px of a row.
  await userEvent.dragAndDrop(row(from), row(to), {
    sourcePosition: { x: 10, y: start.height / 2 },
    targetPosition: { x: 10, y: end.height / 2 },
  });
}

test("dragging the gutter over context and added rows posts their offsets and own changes", async () => {
  const { server } = await renderReview(aState());
  server.on("POST", "/api/comments", () => ({ id: "c_aaaaaa" }));
  await dragGutter(/^Context 3: export function add/, /^Added 5: assertNumber\(b\)/);
  await expect.element(row(/^Context 3/)).toHaveAttribute("aria-selected", "true");
  await expect.element(row(/^Added 5/)).toHaveAttribute("aria-selected", "true");

  await guards().getByRole("button", { name: "Ask", exact: true }).click();
  await userEvent.keyboard("Why both?");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");

  await expect
    .poll(() => server.calls.find((c) => c.method === "POST")?.body)
    .toEqual({
      anchor: {
        kind: "hunk",
        unit: "h_7da8387be1bf",
        commit: 1,
        changes: [2, 3],
        offsets: [2, 3, 4],
      },
      context: {
        commitMessage: "Guard add\n\nadd now rejects strings.",
        path: "src/lib.js",
        lines: ["export function add(a, b) {", "  assertNumber(a);", "  assertNumber(b);"],
      },
      body: "Why both?",
      kind: "question",
    });
  // A question starts out of the hand-off; the reviewer can put it back there.
  await expect
    .poll(() => server.calls.find((c) => c.path === "/api/excluded")?.body)
    .toEqual({ comment: "c_aaaaaa", excluded: true });
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
});

test("selecting code text offers a comment on the rows it spans, and picks them on a press", async () => {
  await renderReview(aState());
  const from = row(/^Added 4/)
    .element()
    .querySelector("span:last-of-type");
  const to = row(/^Context 6/).element();
  const range = document.createRange();
  if (from === null) throw new Error("row 4 has code");
  range.setStart(from, 0);
  range.setEnd(to, 1);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  to.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  // The selection is still there to copy; nothing is picked until the offer is taken.
  const offer = page.getByRole("button", { name: "Comment on lines 4–6" });
  await expect.element(offer).toBeVisible();
  await expect.element(row(/^Added 4/)).toHaveAttribute("aria-selected", "false");
  expect(window.getSelection()?.isCollapsed).toBe(false);
  await offer.click();
  await expect.element(row(/^Added 5/)).toHaveAttribute("aria-selected", "true");
  await expect.element(offer).not.toBeInTheDocument();
  // A press on the gutter picks on its own; a selection still standing is not offered again.
  selection?.addRange(range);
  row(/^Context 3/)
    .element()
    .querySelector("[data-gutter]")
    ?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  await expect.element(page.getByRole("button", { name: /^Comment on/ })).not.toBeInTheDocument();
  await expect.element(row(/^Context 6/)).toHaveAttribute("aria-selected", "true");
  await expect.element(row(/^Context 3/)).toHaveAttribute("aria-selected", "false");
  await expect.element(guards().getByRole("button", { name: "Flag", exact: true })).toBeVisible();
});

test("the keyboard picks rows: Space, Shift+Down to extend, f to flag, Escape to clear", async () => {
  await renderReview(aState());
  const start = row(/^Context 3/).element();
  if (!(start instanceof HTMLElement)) throw new Error("a row is an element");
  start.focus();
  await userEvent.keyboard(" ");
  await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
  await expect.element(row(/^Added 4/)).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("f");
  await expect.element(page.getByRole("textbox", { name: "Flag lines 3-4" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
});

test("keyboard focus draws a 2px outline in the focus colour on rows and buttons", async () => {
  await renderReview(aState());
  const start = row(/^Context 3/).element();
  if (!(start instanceof HTMLElement)) throw new Error("a row is an element");
  start.focus();
  // Focus moved by the keyboard, so :focus-visible matches.
  await userEvent.keyboard("{ArrowDown}");
  const focused = row(/^Added 4/).element();
  await expect.element(row(/^Added 4/)).toHaveFocus();
  const style = getComputedStyle(focused);
  expect(style.outlineStyle).toBe("solid");
  expect(style.outlineWidth).toBe("2px");
  expect(style.outlineOffset).toBe("-2px");
  // The token, as the browser resolves it, so the test names no colour of its own.
  const probe = document.createElement("span");
  probe.style.color = "var(--focus)";
  document.body.append(probe);
  expect(style.outlineColor).toBe(getComputedStyle(probe).color);
  probe.remove();
});

test("added and removed rows are tinted differently from context", async () => {
  await renderReview(aReplacement());
  const rows = page.getByRole("listbox", { name: "Rows of src/lib.js" });
  const background = (name: RegExp) =>
    getComputedStyle(rows.getByRole("option", { name }).first().element()).backgroundColor;
  const tints = [/^Context/, /^Added/, /^Removed/].map(background);
  expect(new Set(tints).size).toBe(3);
});

/** One commit that replaces a content type in place. */
function aReplacement() {
  const hunk = aHunk({
    body: [
      { op: " ", text: "function notFound(res) {\n" },
      { op: "-", text: '  res.writeHead(404, { "content-type": "text/plain" });\n', change: 0 },
      {
        op: "+",
        text: '  res.writeHead(404, { "content-type": "application/json" });\n',
        change: 1,
      },
      { op: " ", text: "}\n" },
    ],
    changeCount: 2,
  });
  return aState({
    commits: [
      aCommit(0, { refs: [{ unit: hunk.id, select: { kind: "lines", changes: [0, 1] } }] }),
    ],
    units: [hunk],
  });
}

test("a replaced row marks only the words that changed, on both sides", async () => {
  await renderReview(aReplacement());
  const rows = page.getByRole("listbox", { name: "Rows of src/lib.js" });
  const removed = rows.getByRole("option", { name: /^Removed/ }).element();
  const added = rows.getByRole("option", { name: /^Added/ }).element();
  const marks = (row: Element, kind: string) =>
    [...row.querySelectorAll(`.${kind}`)].map((m) => m.textContent).join("|");
  await expect.poll(() => marks(added, "dw-add")).toBe("application/json");
  expect(marks(removed, "dw-del")).toBe("text/plain");
});

/** One commit that changes line 26 of a 40-line hunk, so most of it is unchanged context. */
function aLongContext() {
  const body = Array.from({ length: 40 }, (_, i) =>
    i === 25
      ? { op: "+" as const, text: "  limit();\n", change: 0 }
      : { op: " " as const, text: `  line${i + 1}();\n` },
  );
  const hunk = aHunk({ body, changeCount: 1 });
  return aState({
    commits: [aCommit(0, { refs: [{ unit: hunk.id, select: { kind: "lines", changes: [0] } }] })],
    units: [hunk],
  });
}

test("long unchanged context folds into gaps that open in place", async () => {
  await renderReview(aLongContext());
  const rows = page.getByRole("listbox", { name: "Rows of src/lib.js" });
  await expect.element(rows.getByRole("option", { name: /^Added 26/ })).toBeVisible();
  await expect.element(rows.getByRole("option", { name: /^Context 23:/ })).toBeVisible();
  await expect.element(rows.getByRole("option", { name: /^Context 22:/ })).not.toBeInTheDocument();
  // The top gap holds 22 rows and opens the ten nearest the change first.
  await rows.getByRole("button", { name: "Show 10 of 22 unchanged lines" }).click();
  await expect.element(rows.getByRole("option", { name: /^Context 13:/ })).toBeVisible();
  await expect.element(rows.getByRole("option", { name: /^Context 12:/ })).not.toBeInTheDocument();
  await rows.getByRole("button", { name: "Show 12 unchanged lines" }).click();
  await expect.element(rows.getByRole("option", { name: /^Context 1:/ })).toBeVisible();
});

test("rows an earlier commit wrote say so, and later lines fold into a row out of the Tab order", async () => {
  await renderReview(aState());
  const earlier = row(/^Context 1 \(added in commit 1\): import/);
  await expect.element(earlier).toBeVisible();
  expect(earlier.element().querySelector('[title="Added in commit 1"]')).not.toBeNull();
  const first = page.getByRole("listbox", { name: "Rows of src/lib.js" }).nth(0);
  const arrives = first.getByRole("button", { name: /2 lines arrive in commit 2/ });
  await expect.element(arrives).toHaveAttribute("tabindex", "-1");
});

test("the list of later commits opens, closes and takes focus to the one picked", async () => {
  const changes = (index: number, taken: number[]) =>
    aCommit(index, {
      refs: [{ unit: aHunk().id, select: { kind: "lines", changes: taken } }],
    });
  await renderReview(aState({ commits: [changes(0, [0, 1]), changes(1, [2]), changes(2, [3])] }));
  const folded = page.getByRole("button", { name: "2 lines arrive in commits 2–3" });
  const element = folded.element();
  if (!(element instanceof HTMLElement)) throw new Error("the row is an element");
  element.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => page.getByRole("menuitem").all().length).toBe(2);
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("menuitem")).not.toBeInTheDocument();
  await expect.element(folded).toHaveFocus();

  await userEvent.keyboard("{Enter}");
  await page.getByRole("menuitem", { name: /Commit 3/ }).click();
  await expect.element(page.getByRole("heading", { name: "Commit 3" })).toHaveFocus();
});

test("the code of a file starts in one place, whatever its hunks' line numbers", async () => {
  const near = aHunk();
  const far = aHunk({ id: JSON.parse('"h_000000000002"'), oldStart: 1200 });
  await renderReview(
    aState({
      commits: [
        aCommit(0, {
          refs: [near, far].map((h) => ({
            unit: h.id,
            select: { kind: "lines", changes: [0, 1, 2, 3] },
          })),
        }),
      ],
      units: [near, far],
    }),
  );
  const boxes = page.getByRole("listbox", { name: "Rows of src/lib.js" });
  await expect.poll(() => boxes.all().length).toBe(2);
  const starts = boxes
    .elements()
    .map((box) => box.querySelector("[data-code]")?.getBoundingClientRect().left);
  expect(starts[0]).toBe(starts[1]);
});

test("the hunk header names its lines in words and keeps the @@ form in the tooltip", async () => {
  await renderReview(aState());
  const header = guards().element().parentElement?.previousElementSibling;
  expect(header?.textContent).toBe("Lines 1–7 · in add");
  expect(header?.getAttribute("title")).toContain("@@ -1,3 +1,7 @@");
});

test("a pick offers Ask, Flag, then Draw, as 24px buttons in a bar under its last row", async () => {
  await renderReview(aState());
  const start = row(/^Added 4/).element();
  if (!(start instanceof HTMLElement)) throw new Error("a row is an element");
  start.focus();
  await userEvent.keyboard(" ");
  const ask = guards().getByRole("button", { name: "Ask", exact: true });
  await expect.element(ask).toBeVisible();
  const bar = ask.element().parentElement;
  const names = [...(bar?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
  expect(names).toEqual(["Ask", "Flag", "Draw"]);
  expect(ask.element().getBoundingClientRect().height).toBe(24);
  // The bar sits under the row, not on its code.
  expect(bar?.parentElement?.previousElementSibling).toBe(start);
});

test("on a phone a row shows one number column and its code scrolls instead of wrapping", async () => {
  await page.viewport(390, 800);
  try {
    await renderReview(aState());
    const added = row(/^Added 4/).element();
    const numbers = [...added.querySelectorAll("[data-gutter] > span")].filter(
      (cell) => getComputedStyle(cell).display !== "none",
    );
    expect(numbers.map((cell) => cell.textContent)).toEqual(["4"]);
    const code = added.querySelector("[data-code]");
    if (code === null) throw new Error("a row has code");
    expect(getComputedStyle(code).whiteSpace).toBe("pre");
    const scroller = guards().element().parentElement;
    if (scroller === null) throw new Error("the rows sit in a scroller");
    expect(getComputedStyle(scroller).overflowX).toBe("auto");
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  } finally {
    await page.viewport(1280, 900);
  }
});

test("a long hunk renders its first 80 rows and the rest on request", async () => {
  const body = Array.from({ length: 400 }, (_, i) => ({
    op: "+" as const,
    text: `const line${i + 1} = ${i};\n`,
    change: i,
  }));
  const hunk = aHunk({ body, changeCount: 400 });
  const changes = body.map((_, i) => i);
  await renderReview(
    aState({
      commits: [aCommit(0, { refs: [{ unit: hunk.id, select: { kind: "lines", changes } }] })],
      units: [hunk],
    }),
  );
  const rows = page.getByRole("listbox", { name: "Rows of src/lib.js" });
  await expect.element(rows.getByRole("option", { name: /^Added 80:/ })).toBeVisible();
  expect(rows.element().querySelectorAll("[role=option]")).toHaveLength(80);
  await rows.getByRole("button", { name: "Show 240 more of 320 lines" }).click();
  expect(rows.element().querySelectorAll("[role=option]")).toHaveLength(320);
  await rows.getByRole("button", { name: "Show 80 more of 80 lines" }).click();
  expect(rows.element().querySelectorAll("[role=option]")).toHaveLength(400);
});

test("code outside ASCII reads as itself, and a comment on it keeps git's bytes", async () => {
  // As the server holds git's bytes: one character for each byte of the UTF-8.
  const held = (text: string) => String.fromCharCode(...new TextEncoder().encode(text));
  const line = `const done = "✅ 完了 é";`;
  const state = aState();
  const units = state.units.map((unit) =>
    unit.kind === "hunk" && unit.id === aHunk().id
      ? aHunk({
          body: aHunk().body.map((l, i) => (i === 3 ? { ...l, text: `${held(line)}\n` } : l)),
        })
      : unit,
  );
  const { server } = await renderReview({ ...state, units });
  server.on("POST", "/api/comments", () => ({ id: "c_aaaaaa" }));
  const said = row(/^Added 4: const done = "✅ 完了 é"/);
  await expect.element(said.getByText(/完了 é/)).toBeVisible();

  said.element().focus();
  await userEvent.keyboard(" f");
  await userEvent.keyboard("Say it plainly.{Meta>}{Enter}{/Meta}");
  await expect
    .poll(() => server.calls.find((c) => c.method === "POST")?.body)
    .toMatchObject({ context: { lines: [held(line)] } });
});
