// What a press costs, counted: components rendered and elements changed, which do not depend on
// how fast the machine is. Each count is the same on a small branch and a large one.

import { describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { countRenders } from "../test/devtools.ts";
import { aBranch, aComment, aWideBranch } from "../test/factories.ts";
import { indexEntry } from "../test/pages.ts";
import { renderReview, settle } from "../test/render.tsx";

const rows = (file: number) => page.getByRole("listbox", { name: `Rows of src/file-${file}.js` });
const row = (file: number, line: number) =>
  rows(file).getByRole("option", { name: new RegExp(`value_${file}_${line} `) });
const gutterOf = (file: number, line: number) => {
  const gutter = row(file, line).element().querySelector("[data-gutter]");
  if (gutter === null) throw new Error("a gutter");
  return gutter;
};

const tokens = (file: number) => rows(file).element().querySelectorAll('[class*="tok-"]').length;

/** Lets React render what an event changed, without giving the page a frame to scroll in. */
const rendered = () => new Promise((done) => setTimeout(done, 0));

/**
 * Waits until the page has stopped changing by itself: colour arrives a moment after the rows,
 * and would be counted as the press's work.
 */
async function still(): Promise<void> {
  await expect.poll(() => tokens(0)).toBeGreaterThan(0);
  await new Promise<void>((done) => {
    let timer: ReturnType<typeof setTimeout>;
    const watch = new MutationObserver(() => wait());
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        watch.disconnect();
        done();
      }, 250);
    };
    watch.observe(document.body, { childList: true, subtree: true });
    wait();
  });
}

/** A press on a row's gutter, as a mouse makes it. */
async function press(gutter: Element): Promise<void> {
  gutter.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  await rendered();
  gutter.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  await rendered();
}

/** Elements added to and removed from the page while `act` runs. */
async function elementsChanged(act: () => Promise<void>): Promise<number> {
  let changed = 0;
  const count = (nodes: NodeList) => {
    for (const node of nodes) {
      if (node instanceof Element) changed += 1 + node.getElementsByTagName("*").length;
    }
  };
  const watch = new MutationObserver((records) => {
    for (const record of records) {
      count(record.addedNodes);
      count(record.removedNodes);
    }
  });
  watch.observe(document.body, { childList: true, subtree: true });
  await act();
  watch.disconnect();
  return changed;
}

describe.each([5, 50])("on a branch of %i commits", (size) => {
  test("marking a commit Viewed renders that commit and no hunk", async () => {
    await renderReview(aBranch(size));
    await still();
    const head = document.querySelector("#commit-1 [data-running-head]");
    const viewed = head?.querySelector('[role="checkbox"]');
    if (!(viewed instanceof HTMLElement)) throw new Error("the Viewed box");
    const renders = countRenders();
    viewed.click();
    await rendered();
    expect(renders("CommitSection")).toBe(1);
    expect(renders("Hunk")).toBe(0);
  });

  test("picking a row renders its hunk alone and changes a handful of elements", async () => {
    await renderReview(aBranch(size));
    await still();
    const gutter = gutterOf(0, 3);
    const renders = countRenders();
    const changed = await elementsChanged(() => press(gutter));
    await expect.element(row(0, 3)).toHaveAttribute("aria-selected", "true");
    expect(renders("Hunk")).toBe(1);
    expect(renders("CommitSection")).toBe(0);
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThanOrEqual(30);
  });

  test("a comment that arrives on a hunk renders that hunk and its commit", async () => {
    const state = aBranch(size);
    const { server } = await renderReview(state);
    await still();
    const unit = state.units[0]?.id;
    const renders = countRenders();
    server.push({
      type: "comment",
      comment: aComment({
        anchor: { kind: "hunk", unit: unit ?? JSON.parse('""'), commit: 0, changes: [2] },
      }),
    });
    await rendered();
    expect(renders("Hunk")).toBe(1);
    expect(renders("CommitSection")).toBe(1);
  });
});

const chrome = () => document.querySelector("[data-chrome]")?.getBoundingClientRect().height ?? 0;
const top = (commit: number) =>
  document.getElementById(`commit-${commit}`)?.getBoundingClientRect().top ?? -1;

test("colour is on the hunks near the screen only, and every row's words are on the page", async () => {
  await renderReview(aBranch(50, 30));
  await expect.poll(() => tokens(0)).toBeGreaterThan(0);
  expect(tokens(39)).toBe(0);
  await indexEntry(/^40 · Step 40/).click();
  await expect.poll(() => tokens(39)).toBeGreaterThan(0);
  await expect.poll(() => tokens(0)).toBe(0);
  // The browser's find still reaches a row no one has been near.
  window.getSelection()?.removeAllRanges();
  expect(document.body.textContent).toContain("value_20_29");
  expect(
    Reflect.apply(Reflect.get(window, "find"), window, ["value_20_29", false, false, true]),
  ).toBe(true);
});

test("a commit far below the screen is not drawn until the reader nears it", async () => {
  await renderReview(aBranch(50, 30));
  const drawn = () =>
    rows(39)
      .element()
      .querySelector("[data-code]")
      ?.checkVisibility({ contentVisibilityAuto: true });
  expect(drawn()).toBe(false);
  await indexEntry(/^40 · Step 40/).click();
  await expect.poll(drawn).toBe(true);
});

test("a commit takes about the height assumed for it once it is drawn", async () => {
  await renderReview(aWideBranch(30));
  const height = () => document.getElementById("commit-20")?.offsetHeight ?? 0;
  const assumed = height();
  await indexEntry(/^20 · Widen 20/).click();
  await settle();
  await expect.poll(height).not.toBe(0);
  expect(Math.abs(height() - assumed)).toBeLessThanOrEqual(24);
});

test("a jump into commits that were never drawn lands exactly under the header", async () => {
  // Long hunks, so the height assumed for an undrawn commit is well off.
  await renderReview(aBranch(50, 200));
  for (const commit of [40, 7, 45]) {
    await indexEntry(new RegExp(`^${commit} · Step ${commit}`)).click();
    await settle();
    await expect.poll(() => Math.round(Math.abs(top(commit) - chrome()))).toBeLessThanOrEqual(1);
  }
});

test("u lands on a thread in a commit that was never drawn", async () => {
  const state = aBranch(50, 200);
  const unit = state.units[39]?.id;
  await renderReview({
    ...state,
    comments: [
      aComment({
        anchor: { kind: "hunk", unit: unit ?? JSON.parse('""'), commit: 39, changes: [150] },
      }),
    ],
  });
  await userEvent.keyboard("u");
  const card = page.getByRole("article", { name: "Question thread" });
  const off = () => {
    const box = card.element().getBoundingClientRect();
    return Math.round(Math.abs(box.top + box.height / 2 - window.innerHeight / 2));
  };
  await settle();
  await expect.poll(off).toBeLessThanOrEqual(2);
});

test("colour stays on a hunk while the reader has text in it selected", async () => {
  await renderReview(aBranch(50, 30));
  await expect.poll(() => tokens(0)).toBeGreaterThan(0);
  const code = rows(0).element().querySelector("[data-code] span");
  if (code === null) throw new Error("a span");
  window.getSelection()?.selectAllChildren(code);
  await indexEntry(/^40 · Step 40/).click();
  await expect.poll(() => tokens(39)).toBeGreaterThan(0);
  expect(window.getSelection()?.toString()).not.toBe("");
  expect(tokens(0)).toBeGreaterThan(0);
});

test("a new version patches the rows in place, and words typed on a row are found on it again", async () => {
  const before = aBranch(5);
  const { server } = await renderReview(before);
  await press(gutterOf(0, 3));
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await userEvent.keyboard("why three?");
  const kept = row(0, 5).element();

  // The fix adds a line to the first file, which gives its hunk a new unit id.
  const after = aBranch(5);
  const [first, ...others] = after.units;
  if (first?.kind !== "hunk") throw new Error("a hunk");
  const id = JSON.parse('"h_ffffffffffff"');
  const units = [
    {
      ...first,
      id,
      body: [...first.body, { op: "+" as const, text: "// fixed\n", change: 12 }],
      changeCount: 13,
    },
    ...others,
  ];
  const commits = after.commits.map((commit, i) =>
    i === 0 ? { ...commit, refs: [{ unit: id, select: { kind: "rest" as const } }] } : commit,
  );
  server.on("GET", "/api/state", () => ({
    ...after,
    version: 2,
    planHash: "two",
    units,
    commits,
  }));
  server.push({ type: "version", version: JSON.parse("2"), hash: "two", carried: [] });
  await expect.element(rows(0).getByText("// fixed")).toBeVisible();
  expect(kept.isConnected).toBe(true);

  await press(gutterOf(0, 3));
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect.element(page.getByRole("textbox")).toHaveValue("why three?");
});
