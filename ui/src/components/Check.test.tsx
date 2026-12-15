import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../index.css";
import { Check } from "./Check.tsx";

test("the whole labelled row is one target of at least 24px", async () => {
  const changed = vi.fn();
  await render(
    <Check checked={false} onChange={changed} name="Viewed src/lib.js">
      Viewed
    </Check>,
  );
  await page.getByText("Viewed", { exact: true }).click();
  expect(changed).toHaveBeenCalledWith(true);
  const row = page.getByText("Viewed", { exact: true }).element();
  expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(24);
  await expect.element(page.getByRole("checkbox", { name: "Viewed src/lib.js" })).toBeVisible();
});
