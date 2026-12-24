// What the reader has on the page stays with the right lines, within one plan and across a new one.

import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { State } from "../lib/wire.ts";
import { aBranch, aCommit, aHunk, aState } from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";
import type { FakeServer } from "../test/server.ts";

/** A hunk's lines, as the factory takes them. */
type Line = NonNullable<NonNullable<Parameters<typeof aHunk>[0]>["body"]>[number];

const rows = (nth = 0) => page.getByRole("listbox", { name: "Rows of src/a.js" }).nth(nth);
const row = (text: string, nth = 0) =>
  rows(nth).getByRole("option", { name: new RegExp(`: ${text}$`) });
const textbox = () => page.getByRole("textbox");

/** Lines of context, as a hunk body holds them. */
const context = (from: number, count: number): Line[] =>
  Array.from({ length: count }, (_, i) => ({ op: " ", text: `c${from + i}\n` }));

const added = (text: string, change: number): Line => ({
  op: "+",
  text: `${text}\n`,
  change,
});

const unitId = (n: number) => JSON.parse(`"h_${String(n).padStart(12, "0")}"`);

/** One commit holding every hunk of src/a.js. */
function aFile(
  hunks: readonly { id: number; oldStart: number; body: readonly Line[] }[],
  overrides: Partial<State> = {},
): State {
  const units = hunks.map((h) =>
    aHunk({
      id: unitId(h.id),
      path: JSON.parse('"src/a.js"'),
      oldStart: h.oldStart,
      body: h.body,
      changeCount: h.body.filter((line) => line.op !== " ").length,
    }),
  );
  return aState({
    units,
    commits: [
      aCommit(0, {
        message: "Return early",
        refs: units.map((u) => ({
          unit: u.id,
          select: {
            kind: "lines" as const,
            changes: Array.from({ length: u.changeCount }, (_, i) => i),
          },
        })),
      }),
    ],
    ...overrides,
  });
}

/** Picks a row by its gutter, as a mouse does. */
async function pick(text: string, nth = 0): Promise<void> {
  const gutter = row(text, nth).element().querySelector("[data-gutter]");
  if (gutter === null) throw new Error("a gutter");
  gutter.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  await new Promise((done) => setTimeout(done, 0));
  gutter.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
}

const ask = async (): Promise<void> => {
  await page.getByRole("button", { name: "Ask", exact: true }).click();
};

/** The server moves to a new plan version, and the page follows. */
async function swapTo(server: FakeServer, next: State): Promise<void> {
  server.on("GET", "/api/state", () => ({ ...next, version: 2, planHash: "two" }));
  server.push({ type: "version", version: JSON.parse("2"), hash: "two", carried: [] });
  await expect.element(page.getByText("The page now shows", { exact: false })).not.toBeNull();
}

const guard = (at: number) => [...context(at, 2), added("return null;", 0), ...context(at + 2, 2)];

test("words typed on a line do not appear on the same line added in another hunk", async () => {
  await renderReview(
    aFile([
      { id: 1, oldStart: 0, body: guard(0) },
      { id: 2, oldStart: 40, body: guard(40) },
    ]),
  );
  await pick("return null;", 0);
  await ask();
  await userEvent.keyboard("why bail here?");
  // The box follows the pick, keeping what it held for the line it leaves.
  await pick("c0", 0);
  await expect.element(textbox()).toHaveValue("");
  await pick("return null;", 1);
  await expect
    .poll(() => textbox().element().closest("[data-unit]")?.getAttribute("data-unit"))
    .toBe("h_000000000002");
  await expect.element(textbox()).toHaveValue("");
});

test("words typed on an added line are found again when a fix above moves the hunk's start", async () => {
  const before = aFile([{ id: 1, oldStart: 10, body: guard(10) }]);
  const { server } = await renderReview(before);
  await pick("return null;");
  await ask();
  await userEvent.keyboard("why bail here?");
  // The fix touches a line above, so the hunk now starts two base lines earlier.
  await swapTo(
    server,
    aFile([
      {
        id: 2,
        oldStart: 8,
        body: [
          ...context(8, 1),
          added("// fixed", 0),
          ...context(9, 1),
          ...guard(10).map((l) => (l.op === "+" ? { ...l, change: 1 } : l)),
        ],
      },
    ]),
  );
  await expect.element(row("// fixed")).toBeInTheDocument();
  await pick("return null;");
  await ask();
  await expect.element(textbox()).toHaveValue("why bail here?");
});

test("two commits with one title keep their message boxes apart", async () => {
  const state = aBranch(2);
  await renderReview({
    ...state,
    commits: state.commits.map((commit) => ({ ...commit, message: "wip" })),
  });
  const open = async (n: number) => {
    await page.getByRole("button", { name: `More on commit ${n}` }).click();
    await page.getByRole("menuitem", { name: "Comment on the commit message" }).click();
    // Typing before the menu has gone would go to the menu.
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  };
  await open(1);
  await page.getByRole("textbox").fill("about the first");
  await open(2);
  await expect.poll(() => page.getByRole("textbox").elements().length).toBe(2);
  await expect.element(page.getByRole("textbox").nth(1)).toHaveValue("");
});

test("context the reader opened stays open on the same lines after a new version", async () => {
  const body = [...context(0, 20), added("x", 0), ...context(20, 20)];
  const { server } = await renderReview(aFile([{ id: 1, oldStart: 0, body }]));
  await page
    .getByRole("button", { name: /^Show 10 of 17 unchanged lines$/ })
    .first()
    .click();
  await expect.element(row("c16")).toBeInTheDocument();
  await expect.element(row("c7")).toBeInTheDocument();
  // Eight lines added at the top shift every row below them.
  const lines = Array.from({ length: 8 }, (_, i) => added(`// new ${i}`, i));
  const shifted = [...lines, ...context(0, 20), added("x", 8), ...context(20, 20)];
  await swapTo(server, aFile([{ id: 2, oldStart: 0, body: shifted }]));
  await expect.element(row("// new 0")).toBeInTheDocument();
  await expect.element(row("c16")).toBeInTheDocument();
  await expect.element(row("c7")).toBeInTheDocument();
});
