import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { aCoverage, aState } from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";

afterEach(async () => {
  await page.viewport(1280, 900);
});

const chromeHeight = () =>
  document.querySelector("[data-chrome]")?.getBoundingClientRect().height ?? 0;
const stickyTop = () =>
  Number.parseFloat(
    getComputedStyle(document.querySelector("section header") ?? document.body).top,
  );

test("a banner sits in the sticky chrome and the commit headers stick below it", async () => {
  const { server } = await renderReview(aState());
  expect(chromeHeight()).toBe(44);
  server.push({ type: "ended", review: "/tmp/v1.json" });
  await expect.element(page.getByRole("alert")).toMatchTextContent("This review has ended");
  await expect.poll(chromeHeight).toBeGreaterThan(44);
  await expect.poll(stickyTop).toBe(chromeHeight());
});

test("once the review ends, Submit becomes the way to the hand-off", async () => {
  const { server } = await renderReview(aState());
  server.push({ type: "ended", review: "/tmp/v1.json" });
  await page.getByRole("button", { name: "Open hand-off" }).click();
  await expect.poll(() => location.pathname.endsWith("/report")).toBe(true);
  history.replaceState(null, "", "/");
});

test("while reconnecting a pill says so and the write buttons say why they do nothing", async () => {
  const { server } = await renderReview(aState());
  server.setDown(true);
  server.drop();
  await expect.element(page.getByRole("status").filter({ hasText: "Reconnecting" })).toBeVisible();
  const submit = page.getByRole("button", { name: "Submit review" });
  await expect.element(submit).toHaveAttribute("aria-disabled", "true");
  await submit.click({ force: true });
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await submit.hover();
  await expect.element(page.getByRole("tooltip")).toMatchTextContent(/Reconnecting/);
  const ask = page.getByRole("button", { name: "Ask about the branch" });
  await expect.element(ask).toHaveAttribute("aria-disabled", "true");
  await ask.click({ force: true });
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();

  server.setDown(false);
  await expect.element(submit).not.toHaveAttribute("aria-disabled");
  await userEvent.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");
  await expect.element(page.getByRole("dialog")).toBeVisible();
});

test("a new plan version shows a bar with Got it, and Got it takes it away", async () => {
  const { server } = await renderReview(aState());
  server.on("GET", "/api/state", () => aState({ version: JSON.parse("2") }));
  server.push({ type: "version", version: JSON.parse("2"), hash: "h2", carried: [] });
  const bar = page.getByRole("status", { name: "New plan version" });
  await expect.element(bar).toMatchTextContent(/Plan v2/);
  await expect.poll(chromeHeight).toBeGreaterThan(44);
  await bar.getByRole("button", { name: "Got it" }).click();
  await expect.element(bar).not.toBeInTheDocument();
  await expect.poll(chromeHeight).toBe(44);
});

test("on a phone the index gives way to the stack, and coverage moves into ⋯", async () => {
  await page.viewport(390, 844);
  await renderReview(aState(), (server) => server.on("GET", "/api/coverage", () => aCoverage()));
  // Hidden on a phone, so it is out of the accessibility tree too.
  await expect.element(page.getByRole("navigation", { name: "Index" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("banner").getByText("1/2", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/^Commit 1 of \d ·/)).not.toBeVisible();
  await expect.element(page.getByRole("button", { name: "Submit review" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Coverage" })).not.toBeInTheDocument();
  expect(document.documentElement.scrollWidth).toBe(390);

  await page.getByRole("button", { name: "Page options" }).click();
  await expect.element(page.getByText("Tests ran 66% of changed lines")).toBeVisible();
  await page.getByRole("menuitemcheckbox", { name: "Show coverage" }).click();
  expect(document.querySelector("[data-coverage]")).toBeNull();

  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await userEvent.keyboard("s");
  await expect.element(page.getByRole("menuitem", { name: /Guard add/ })).toBeVisible();
});

test("with the index open the header keeps ‹1/2› and the name links to every session", async () => {
  await renderReview(aState());
  await expect.element(page.getByRole("navigation", { name: "Index" })).toBeVisible();
  await expect.element(page.getByRole("banner").getByText("1/2", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/^Commit 1 of \d ·/)).not.toBeVisible();
  await expect.element(page.getByRole("button", { name: "Next commit" })).toBeVisible();
  await expect.element(page.getByRole("link", { name: "follow-me" })).toHaveAttribute("href", "/");
});
