import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { aState } from "../test/factories.ts";
import { indexEntry } from "../test/pages.ts";
import { renderReview } from "../test/render.tsx";

const concern = {
  id: "k_00000001",
  unit: "h_7da8387be1bf",
  severity: "major",
  kind: "missing-test",
  text: "No test covers add('1', 2).",
  lines: [2],
};

function withConcern() {
  const state = aState();
  return aState({
    commits: state.commits.map((c) =>
      c.index === 1 ? JSON.parse(JSON.stringify({ ...c, concerns: [concern] })) : c,
    ),
  });
}

test("a concern sits under its line; Keep with a new severity records both, Dismiss folds it", async () => {
  const { server } = await renderReview(withConcern());
  server.on("POST", /^\/api\/concerns\//, (call) => {
    const body = JSON.parse(JSON.stringify(call.body));
    server.push({ type: "concern", concernId: JSON.parse('"k_00000001"'), ...body });
    return {};
  });
  const card = page.getByRole("article", { name: "Agent concern" });
  await expect.element(card.getByText("No test covers add('1', 2).")).toBeVisible();

  await card.getByRole("button", { name: "Severity major" }).click();
  await page.getByRole("menuitemradio", { name: /blocker/i }).click();
  await card.getByRole("button", { name: "Keep it", exact: true }).click();
  const kept = page.getByRole("article", { name: "Kept concern" });
  // The line says how severe it is, and opens to the whole concern, where that can be changed.
  await expect.element(kept.getByText("blocker", { exact: false })).toBeVisible();
  expect(server.calls.at(-1)?.body).toEqual({ decision: "kept", severity: "blocker" });
  await kept.getByRole("button", { expanded: false }).click();
  await expect.element(kept.getByRole("button", { name: "Kept" })).toHaveFocus();
  await kept.getByRole("button", { name: "Severity blocker" }).click();
  await page.getByRole("menuitemradio", { name: /minor/i }).click();
  await expect.element(kept.getByRole("button", { name: "Severity minor" })).toBeVisible();
  expect(server.calls.at(-1)?.body).toEqual({ decision: "kept", severity: "minor" });
  // Back to what the agent said: what was picked before the Keep does not return.
  await kept.getByRole("button", { name: "Severity minor" }).click();
  await page.getByRole("menuitemradio", { name: /major/i }).click();
  await expect.element(kept.getByRole("button", { name: "Severity major" })).toBeVisible();
  expect(server.calls.at(-1)?.body).toEqual({ decision: "kept" });

  await kept.getByRole("button", { name: "Dismiss" }).click();
  const dismissed = page.getByRole("article", { name: "Dismissed concern" });
  await dismissed.getByRole("button", { name: "Keep instead" }).click();
  await expect.element(kept).toBeVisible();
  expect(server.calls.at(-1)?.body).toEqual({ decision: "kept" });
});

test("a concern brackets its lines in the gutter, names them, and tints them while hovered", async () => {
  await renderReview(withConcern());
  const card = page.getByRole("article", { name: "Agent concern" });
  await expect.element(card.getByText("line 4", { exact: true })).toBeVisible();
  const line = page
    .getByRole("listbox", { name: "Rows of src/lib.js" })
    .nth(1)
    .getByRole("option", { name: /^Added 4/ });
  expect(line.element().querySelector('[data-bracket="concern"]')).not.toBeNull();
  // The pointer may rest where the card appeared; start from outside it.
  await userEvent.unhover(card);
  await expect.poll(() => line.element().hasAttribute("data-concern-tint")).toBe(false);
  await userEvent.hover(card);
  await expect.poll(() => line.element().hasAttribute("data-concern-tint")).toBe(true);
  // Unhover parks the pointer at the page's middle, which a long page can put on the card itself.
  await userEvent.hover(page.getByRole("banner"));
  await expect.poll(() => line.element().hasAttribute("data-concern-tint")).toBe(false);
});

test("an undecided blocker is marked in red and named, and deciding it takes the red away", async () => {
  const state = withConcern();
  const blocked = {
    ...state,
    commits: state.commits.map((c) =>
      c.index === 1
        ? JSON.parse(JSON.stringify({ ...c, concerns: [{ ...concern, severity: "blocker" }] }))
        : c,
    ),
  };
  const { server } = await renderReview(blocked);
  server.on("POST", /^\/api\/concerns\//, (call) => {
    const body = JSON.parse(JSON.stringify(call.body));
    server.push({ type: "concern", concernId: JSON.parse('"k_00000001"'), ...body });
    return {};
  });
  const line = page
    .getByRole("listbox", { name: "Rows of src/lib.js" })
    .nth(1)
    .getByRole("option", { name: /^Added 4.* · blocker$/ });
  await expect.element(line).toBeVisible();
  expect(line.element().querySelector('[data-bracket="blocker"]')).not.toBeNull();
  await expect.element(indexEntry("2 · Guard add · 1 concern to decide · 1 blocker")).toBeVisible();
  const red = () => document.querySelectorAll('[data-concern-mark="blocker"]').length;
  expect(red()).toBeGreaterThan(0);

  const card = page.getByRole("article", { name: "Agent concern" });
  await card.getByRole("button", { name: "Keep it", exact: true }).click();
  await expect.element(indexEntry("2 · Guard add")).toBeVisible();
  expect(red()).toBe(0);
  expect(document.querySelector('[data-bracket="blocker"]')).toBeNull();
});
