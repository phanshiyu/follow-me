import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { aComment, aCommit, aHunk, aReply, aState, aWideTable } from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";

/** The two-commit state with a conventional title and a markdown body on the second commit. */
function conventionalState() {
  const base = aState();
  return aState({
    commits: [
      base.commits[0] ?? aCommit(0),
      aCommit(1, {
        message: "feat(guard): reject strings in add\n\nEach call checks **both** arguments.",
        narration: "Read the order of the checks first.",
        refs: [{ unit: aHunk().id, select: { kind: "lines", changes: [2, 3] } }],
      }),
    ],
  });
}

test("a commit heading is focusable by the page, keeps its full title, and shows the type above it", async () => {
  await renderReview(conventionalState());
  const heading = page.getByRole("heading", { name: "feat(guard): reject strings in add" });
  await expect.element(heading).toBeVisible();
  expect(heading.element().id).toBe("commit-2-heading");
  expect(heading.element().getAttribute("tabindex")).toBe("-1");
  const section = page.getByRole("region", { name: "feat(guard): reject strings in add" });
  await expect.element(section).toBeInTheDocument();
  await expect.element(section.getByText("feat · guard")).toBeVisible();
});

test("the commit body renders as markdown and the agent's note speaks in its own aside", async () => {
  await renderReview(conventionalState());
  await expect.element(page.getByText("both", { exact: true })).toHaveProperty("tagName", "STRONG");
  const note = page.getByRole("complementary", { name: "Agent's note" }).first();
  await expect.element(note).toMatchTextContent(/Read the order of the checks first\.$/);
});

test("a file bar carries the path, a copy button and the file's own counts", async () => {
  await renderReview(aState());
  const section = page.getByRole("region", { name: "Guard add" });
  await expect.element(section.getByRole("button", { name: "Copy path src/lib.js" })).toBeVisible();
  await expect.element(section.getByText("+2", { exact: true }).first()).toBeVisible();
});

test("the end of a commit marks it read, and a read commit folds to a summary that opens", async () => {
  await renderReview(aState());
  const first = page.getByRole("region", { name: "Add the number guard import" });
  await first.getByRole("button", { name: /Mark read & continue/ }).click();
  const summary = first.getByRole("button", { name: /Show commit 1/ });
  await expect.element(summary).toHaveAttribute("aria-expanded", "false");
  await expect.element(summary).toHaveTextContent("Show commit 1: 1 file · +2");
  await expect.element(first.getByRole("listbox")).not.toBeInTheDocument();
  await summary.click();
  await expect.element(first.getByRole("listbox")).toBeVisible();
  await expect
    .element(first.getByRole("button", { name: /Hide commit 1/ }))
    .toHaveAttribute("aria-expanded", "true");
});

/** A commit of two long files with a full-width reply in the first, then a commit of one more. */
function longFiles() {
  const file = (n: number, path: string) =>
    aHunk({
      id: JSON.parse(`"h_00000000000${n}"`),
      path: JSON.parse(`"${path}"`),
      body: Array.from({ length: 60 }, (_, i) => ({
        op: "+" as const,
        text: `const value${i} = ${i};\n`,
        change: i,
      })),
      changeCount: 60,
    });
  const units = [file(1, "src/one.js"), file(2, "src/two.js"), file(3, "src/three.js")];
  const taking = (...ids: number[]) =>
    ids.map((i) => ({ unit: units[i]?.id ?? "", select: { kind: "rest" as const } }));
  const wide = aComment({
    anchor: {
      kind: "hunk",
      unit: JSON.parse('"h_000000000001"'),
      commit: 0,
      changes: [30],
      offsets: [30],
    },
    replies: [aReply({ body: aWideTable() })],
  });
  return aState({
    units,
    commits: [
      aCommit(0, { refs: JSON.parse(JSON.stringify(taking(0, 1))) }),
      aCommit(1, { refs: JSON.parse(JSON.stringify(taking(2))) }),
    ],
    comments: [wide],
  });
}

test.each([1440, 390])(
  "the path and Read box of the file being read are on top all the way through, %i wide",
  async (width) => {
    await page.viewport(width, 900);
    await renderReview(longFiles());
    const frames = () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const chrome = () =>
      document.querySelector("[data-chrome]")?.getBoundingClientRect().height ?? 0;
    // Whether nothing is painted over it: from the top down, the first thing at its place with a
    // ground of its own is itself or part of the file's bar. A clear box over it hides nothing.
    const onTop = (element: Element) => {
      const box = element.getBoundingClientRect();
      // A long path is cut short on a phone, so its start is asked, not its middle.
      const stack = document.elementsFromPoint(box.x + 8, box.y + box.height / 2);
      const over = stack.find(
        (hit) =>
          element.contains(hit) || getComputedStyle(hit).backgroundColor !== "rgba(0, 0, 0, 0)",
      );
      const own = element.closest("[data-file-head]");
      return over !== undefined && own?.contains(over) === true;
    };
    // Hit testing skips what takes no pointer, however much it covers, so for the length of the
    // test everything takes it.
    const painted = document.createElement("style");
    painted.textContent = "* { pointer-events: auto !important; }";
    document.head.append(painted);
    const read = new Set<string>();
    const hidden = new Set<string>();
    const end = document.getElementById("commit-2")?.getBoundingClientRect().bottom ?? 0;
    for (let y = 0; y < end; y += 24) {
      window.scrollTo(0, y);
      await frames();
      // The code just under the row the bar sticks in says which file the reader is in.
      const code = document.querySelector('[role="listbox"]')?.getBoundingClientRect();
      const rows = document
        .elementFromPoint((code?.left ?? 0) + 30, chrome() + 40)
        ?.closest('[role="listbox"]');
      const path = rows?.getAttribute("data-path");
      if (!rows || !path) continue;
      read.add(path);
      const bar = rows.closest("[data-commit]")?.querySelector(`[title="${path}"]`);
      const box = bar?.closest("[data-file-head]")?.querySelector('[role="checkbox"]');
      if (!bar || !box || !onTop(bar) || !onTop(box)) hidden.add(`${path} at ${window.scrollY}`);
    }
    painted.remove();
    expect([...read]).toEqual(["src/one.js", "src/two.js", "src/three.js"]);
    expect([...hidden].slice(0, 3)).toEqual([]);
    await page.viewport(1280, 900);
  },
  60_000,
);
