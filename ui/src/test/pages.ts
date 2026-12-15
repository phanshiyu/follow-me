// Named places and actions on the review page, shared by the page tests.

import { expect } from "vitest";
import { page } from "vitest/browser";

export const index = () => page.getByRole("navigation", { name: "Index" });

/** An index row or rail number, named "4 · title · marks". */
export const indexEntry = (name: string | RegExp) => index().getByRole("button", { name });

/**
 * Scrolls to a commit from the index and waits until it is the current one and the scroll, which
 * glides for a click, has settled with the commit under the header.
 */
export async function goToCommit(name: RegExp): Promise<void> {
  const entry = indexEntry(name);
  await entry.click();
  await expect.element(entry).toHaveAttribute("aria-current", "location");
  const section = document.getElementById(`commit-${Number(entry.element().dataset["entry"]) + 1}`);
  const header = document.querySelector("[data-chrome]")?.getBoundingClientRect().height ?? 44;
  await expect.poll(() => Math.round(section?.getBoundingClientRect().top ?? -1)).toBe(header);
}
