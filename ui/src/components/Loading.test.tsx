import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../index.css";
import { ErrorCard, Loading } from "./Loading.tsx";

test("a load shows nothing for a moment, then the page's outline, busy", async () => {
  await render(<Loading />);
  const loading = page.getByRole("main", { name: "Loading the review" });
  await expect.element(loading).toHaveAttribute("aria-busy", "true");
  expect(document.querySelector("[data-skeleton]")).toBeNull();
  await expect.poll(() => document.querySelector("[data-skeleton]")).not.toBeNull();
});

test("a failure is a card that says so and leads to every session", async () => {
  await render(<ErrorCard title="This review isn't available" detail="It finished." />);
  await expect
    .element(page.getByRole("heading", { name: "This review isn't available" }))
    .toBeVisible();
  await expect.element(page.getByText("It finished.")).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "All sessions" }))
    .toHaveAttribute("href", "/");
});
