import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { aLongState } from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";

const headSpine = () => document.querySelector<HTMLElement>("header [data-spine]");
const fills = (spine: HTMLElement | null) => [
  ...(spine?.querySelectorAll<HTMLElement>("[data-fill]") ?? []),
];

test("the running head carries one spine segment per commit, the current one in ochre", async () => {
  await renderReview(aLongState());
  const segments = fills(headSpine());
  expect(segments).toHaveLength(8);
  expect(segments[0]?.className).toContain("bg-ochre");
  expect(segments[1]?.className).toContain("scale-x-0");
});

test("reading a commit fills its segment with ink, on the title page and in the running head", async () => {
  await renderReview(aLongState());
  await page.getByRole("checkbox", { name: "Viewed commit 2" }).click();
  const title = document.querySelector<HTMLElement>('section[aria-label="Branch"] [data-spine]');
  await expect.poll(() => fills(title)[1]?.className).toContain("scale-x-100");
  expect(fills(headSpine())[1]?.className).toContain("bg-foreground");
  // The title page's segment says so to a screen reader as well.
  await expect
    .element(
      page
        .getByRole("list", { name: "Commits" })
        .getByRole("button", { name: /^2 · Guard add · viewed/ }),
    )
    .toBeInTheDocument();
});

test("a chapter's running head says its title only once the title has scrolled under it", async () => {
  await renderReview(aLongState());
  const head = () => document.querySelector<HTMLElement>("#commit-3 [data-running-head]");
  expect(head()?.hasAttribute("data-stuck")).toBe(false);
  const heading = document.getElementById("commit-3-heading");
  if (heading === null) throw new Error("commit 3 has a heading");
  window.scrollBy(0, heading.getBoundingClientRect().bottom + 200);
  await expect.poll(() => head()?.hasAttribute("data-stuck")).toBe(true);
  window.scrollTo(0, 0);
  await expect.poll(() => head()?.hasAttribute("data-stuck")).toBe(false);
});
