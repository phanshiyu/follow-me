import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { aCommit, aHunk, aState } from "../test/factories.ts";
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

test("the end of a commit marks it Viewed, and a Viewed commit folds to a summary that opens", async () => {
  await renderReview(aState());
  const first = page.getByRole("region", { name: "Add the number guard import" });
  await expect.element(first.getByText("End of commit 1")).toBeVisible();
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
