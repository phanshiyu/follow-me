import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { aComment, aReportItem, aState } from "../test/factories.ts";
import { renderHandoff, renderPages } from "../test/render.tsx";

const flag = aComment({ kind: undefined, body: "Guard both arguments in one call." });
const question = aComment({ id: JSON.parse('"c_qqqqqq"'), body: "Why check a before b?" });
const items = [
  aReportItem(),
  aReportItem({
    kind: "question",
    severity: null,
    newLine: 4,
    startNewLine: null,
    body: "Why check a before b?\n\n<details><summary>Answer</summary>\n\nBecause **a** is read first.\n\n</details>",
    excluded: true,
  }),
];

test("flags go by default, a question can be included, and a failed toggle springs back", async () => {
  const { server } = await renderHandoff(aState({ comments: [flag, question] }), items);
  await expect.element(page.getByText("1 included · 1 excluded")).toBeVisible();
  const asked = page.getByRole("article", { name: "Question src/lib.js:4 (new)" });
  // Answered, so it does not ask for anything.
  await expect.element(asked.getByText("still open")).not.toBeInTheDocument();
  await expect.element(asked.getByText("Agent")).toBeVisible();
  await expect.element(asked.getByText("  assertNumber(a);")).toBeVisible();

  server.on("POST", "/api/excluded", () => ({}));
  await asked.getByRole("checkbox", { name: "Include src/lib.js:4 (new)" }).click();
  await expect.element(page.getByText("2 included · 0 excluded")).toBeVisible();
  expect(server.calls.at(-1)).toEqual({
    method: "POST",
    path: "/api/excluded",
    body: { comment: "c_qqqqqq", excluded: false },
  });

  server.on("POST", "/api/excluded", () => {
    throw new Error("disk full");
  });
  const flagged = page.getByRole("article", { name: "Flag src/lib.js:4-5 (new)" });
  await flagged.getByRole("checkbox").click();
  await expect.element(page.getByText("2 included · 0 excluded")).toBeVisible();
  await expect.element(flagged.getByRole("checkbox")).toBeChecked();
});

test("an item said before a swap names the version its code changed after and toggles by id", async () => {
  const before = aComment({ id: JSON.parse('"c_vvvvvv"'), body: "Name the failure." });
  const carried = { comment: before, unit: null, offsets: null, changed: true, path: null };
  const state = aState({ version: JSON.parse("3"), carried: [{ ...carried, newLine: null }] });
  const gone = aReportItem({
    id: "c_vvvvvv",
    body: "Name the failure.",
    newLine: null,
    startNewLine: null,
    changed: { since: 2, gone: true },
  });
  const { server } = await renderHandoff(state, [gone]);
  const card = page.getByRole("article", { name: "Flag src/lib.js" });
  await expect.element(card.getByText("code gone after v2")).toBeVisible();
  await expect.element(card.getByText("  assertNumber(a);")).toBeVisible();

  server.on("POST", "/api/excluded", () => ({}));
  await card.getByRole("checkbox").click();
  expect(server.calls.at(-1)).toEqual({
    method: "POST",
    path: "/api/excluded",
    body: { comment: "c_vvvvvv", excluded: true },
  });
});

test("an excluded item says so in words and stays readable; a quote shows its diff marks", async () => {
  const added = aComment({
    kind: undefined,
    body: "Guard both arguments in one call.",
    anchor: JSON.parse(
      JSON.stringify({
        kind: "hunk",
        unit: "h_7da8387be1bf",
        commit: 1,
        changes: [2],
        offsets: [3],
      }),
    ),
  });
  await renderHandoff(aState({ comments: [added, question] }), items);
  const asked = page.getByRole("article", { name: "Question src/lib.js:4 (new)" });
  await expect.element(asked.getByText("Excluded", { exact: true })).toBeVisible();
  expect(getComputedStyle(asked.element()).opacity).toBe("1");
  const flagged = page.getByRole("article", { name: "Flag src/lib.js:4-5 (new)" });
  const row = flagged.getByText("  assertNumber(a);").element().parentElement;
  expect(row?.textContent).toBe("+  assertNumber(a);");
});

test("the report still shows when the hand-off opens after the review ended and the server went", async () => {
  const { server } = await renderPages(aState({ comments: [flag, question] }), items);
  server.push({ type: "ended", review: "/tmp/v1.json" });
  await expect.poll(() => server.calls.some((c) => c.path.startsWith("/api/report"))).toBe(true);
  server.setDown(true);
  await page.getByRole("banner").getByRole("button", { name: "Open hand-off" }).click();
  await expect
    .element(page.getByRole("article", { name: "Flag src/lib.js:4-5 (new)" }))
    .toBeVisible();
  await expect.element(page.getByRole("checkbox")).not.toBeInTheDocument();
  await expect.element(page.getByText("The report did not load")).not.toBeInTheDocument();
  history.replaceState(null, "", "/");
});
