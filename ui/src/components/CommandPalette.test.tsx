import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { aComment, aGuardedState } from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";
import { matches } from "./CommandPalette.tsx";

const box = () => page.getByRole("combobox", { name: "Go to a commit, file, thread or action" });
const thread = () =>
  page.getByRole("group", { name: "Threads" }).getByRole("option", { selected: true });
const heading = (n: number) =>
  document.getElementById(`commit-${n}-heading`) ?? document.getElementById(`commit-${n}-title`);

test("every word typed has to appear, in any order", () => {
  const entry = { kind: "File" as const, label: "src/guard.js", hint: "in commit 6" };
  expect(matches(entry, "guard 6")).toBe(true);
  expect(matches(entry, "FILE guard")).toBe(true);
  expect(matches(entry, "guard 7")).toBe(false);
  expect(matches(entry, "")).toBe(true);
});

test("⌘K finds a commit by its title and goes there, with focus", async () => {
  await renderReview(aGuardedState());
  await userEvent.keyboard("{Meta>}k{/Meta}");
  await expect.element(box()).toHaveFocus();
  await userEvent.keyboard("step 5");
  await expect.element(page.getByRole("option", { selected: true })).toMatchTextContent(/5 · /);
  await userEvent.keyboard("{Enter}");
  await expect.element(box()).not.toBeInTheDocument();
  await expect.poll(() => document.activeElement).toBe(heading(5));
});

test("the palette reaches threads and actions, and the arrows move between results", async () => {
  await renderReview(aGuardedState({ comments: [aComment({ body: "Why check a first?" })] }));
  await userEvent.keyboard("{Control>}k{/Control}");
  await userEvent.keyboard("why check");
  await expect.element(thread()).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => document.activeElement?.getAttribute("data-thread-id")).toBe("c_aaaaaa");

  await userEvent.keyboard("{Meta>}k{/Meta}");
  await userEvent.keyboard("theme");
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(page.getByRole("option", { selected: true })).toMatchTextContent(/Dark/);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(true);
  await userEvent.keyboard("{Meta>}k{/Meta}");
  await userEvent.keyboard("theme light{Enter}");
  await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);

  await userEvent.keyboard("{Meta>}k{/Meta}");
  await userEvent.keyboard("zzzz");
  await expect.element(page.getByText("Nothing matches.")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(box()).not.toBeInTheDocument();
});

test("the palette asks for a diagram of the commit at the top, and finds a request with no words", async () => {
  const request = aComment({
    id: JSON.parse('"c_draw03"'),
    kind: "question",
    draw: true,
    body: "",
    anchor: { kind: "message", commit: 0 },
  });
  const { server } = await renderReview(aGuardedState({ comments: [request] }));
  server.on("POST", "/api/comments", () => ({ id: "c_draw04" }));
  await userEvent.keyboard("{Control>}k{/Control}");
  // Which commit is at the top depends on where the page is scrolled; any one will do.
  await userEvent.keyboard("draw commit");
  await expect
    .element(page.getByRole("option", { selected: true }))
    .toMatchTextContent(/Draw commit \d+/);
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => server.calls.find((c) => c.path === "/api/comments")?.body)
    .toMatchObject({ draw: true, body: "", anchor: { kind: "message" } });

  await userEvent.keyboard("{Control>}k{/Control}");
  await userEvent.keyboard("diagram request");
  await expect.element(thread()).toBeVisible();
});

test("the next unread commit leads the list, so Enter on an empty box does not submit", async () => {
  await renderReview(aGuardedState());
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect
    .element(page.getByRole("option", { selected: true }))
    .toMatchTextContent(/^Next unviewed commit/);
  const actions = page.getByRole("group", { name: "Actions" });
  await expect.element(actions.getByRole("option").nth(1)).toMatchTextContent(/^Submit review/);
  await expect.element(page.getByRole("group", { name: "Commits" })).toBeVisible();
  await expect.element(page.getByRole("group", { name: "Threads" })).not.toBeInTheDocument();
});
