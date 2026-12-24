import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { aState } from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";

const marks = () => [...document.querySelectorAll("[data-syntax-issue]")];
const markedCommits = () =>
  marks().map((m) => m.closest("section[data-commit]")?.getAttribute("data-commit"));
const path = () => {
  const unit = aState().units[0];
  if (unit === undefined) throw new Error("a unit");
  return unit.path;
};

test("a file that stops parsing is marked on its commit and counted in the header", async () => {
  const { server } = await renderReview(aState({ checks: null }));
  expect(marks()).toHaveLength(0);
  const at = () => document.querySelector("#commit-2")?.getBoundingClientRect().top;
  const before = at();

  server.push({
    type: "checks",
    version: aState().version,
    issues: [{ commit: 1, path: path(), message: "line 3: SyntaxError: Unexpected end of input" }],
    blocked: true,
    failure: null,
  });
  await expect.element(page.getByRole("button", { name: "1 file does not parse" })).toBeVisible();
  expect(markedCommits()).toEqual(["1"]);
  expect(marks()[0]?.getAttribute("title")).toBe("line 3: SyntaxError: Unexpected end of input");
  // Neither mark adds height, so nothing below moves.
  expect(at()).toBe(before);

  server.push({
    type: "checks",
    version: aState().version,
    issues: [],
    blocked: false,
    failure: null,
  });
  await expect.poll(() => marks().length).toBe(0);
  await expect.element(page.getByRole("button", { name: /parse/ })).not.toBeInTheDocument();
});

test("a split that could not be written says why in the header", async () => {
  await renderReview(
    aState({
      checks: { issues: [], blocked: false, failure: "branch feature-split already exists" },
    }),
  );
  await expect.element(page.getByRole("button", { name: "Split not written" })).toBeVisible();
});
