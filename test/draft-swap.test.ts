/**
 * The whole loop on a real server and browser: the agent saves, the reader types, more lines go in,
 * the agent commits and runs follow-me, and the page swaps to the new plan under them.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { loadDiff } from "../src/git.ts";
import { browserPage, pick, readAt, row, top } from "./draft-browser.ts";
import type { Review } from "./draft-review.ts";

const browser = browserPage();

/** Functions whose bodies all read the same, so only a line's place tells it from another. */
const alike = (name: string, count: number) =>
  Array.from(
    { length: count },
    (_, i) => `export function ${name}${i}() {\n  return null;\n}\n`,
  ).join("");

const base = { "first.ts": "export const start = 0;\n", "second.ts": "export const other = 0;\n" };
const tip = {
  "first.ts": `export const start = 0;\n${alike("one", 8)}`,
  "second.ts": `export const other = 0;\n${alike("f", 8)}`,
};

const open = (t: Parameters<typeof browser>[0]) =>
  browser(t, base, tip, { commits: [["first.ts"], ["second.ts"]] });

/** The agent commits what is on disk and runs follow-me with each commit's files. */
async function commitAndSwap(r: Review, commits: readonly (readonly string[])[]): Promise<void> {
  r.repo.git("add", "--all", "--", ".", ":(exclude).follow-me");
  r.repo.git("commit", "--quiet", "--message", "fix");
  r.run("extract", "--base", "main");
  const diff = await loadDiff(r.repo.dir, "main", "feat");
  const plan = {
    schema: "follow-me/plan@1",
    base: diff.base,
    tip: diff.tip,
    commits: commits.map((paths, i) => ({
      message: `commit ${i + 1}`,
      units: [...diff.units.values()].filter((u) => paths.includes(u.path)).map((u) => u.id),
    })),
    responses: [],
  };
  writeFileSync(join(r.dir, "draft.json"), JSON.stringify(plan));
  const swapped = r.run("--no-open", "--wait", "0");
  assert.match(swapped.out, /plan v2/, swapped.out);
}

/** The body row of function `name`, the one under its header. */
const bodyOf = (page: Page, path: string, name: string) =>
  page
    .locator(`[data-path="${path}"] div:has(> [data-rid]:has-text("function ${name}("))`)
    .locator("xpath=following-sibling::div[1]")
    .locator("[data-rid]")
    .first();

/** The line a comment is on, and the one above it, as the server now has them. */
async function linesOf(r: Review, body: string): Promise<string[]> {
  const state = JSON.parse((await r.state()).text);
  const comment = state.comments.find((c: { body: string }) => c.body === body);
  const carried = (state.carried ?? []).find(
    (c: { comment: { body: string } }) => c.comment.body === body,
  );
  // Where the draft says it is now, else where it was made or carried to.
  const place = state.draft?.places?.[comment?.id ?? ""] ?? comment?.anchor ?? carried;
  const units = [
    ...state.units,
    ...(state.draft?.files ?? []).flatMap((f: { units: [] }) => f.units),
  ];
  const held = units.findLast((u: { id: string }) => u.id === place?.unit);
  const at = place?.offsets?.[0];
  return [held?.body[at - 1]?.text, held?.body[at]?.text];
}

test("words, line, focus and place survive the saves, the commit and the swap", async (t) => {
  const { r, page } = await open(t);
  const second = (text: string) => r.repo.write("second.ts", text);

  // The agent's first fix, and a new file the plan does not have.
  const fixed = tip["second.ts"].replace("f1() {\n  return null;", "f1() {\n  return 1;");
  second(fixed);
  await row(page, "second.ts", "return 1;").waitFor();
  r.repo.write("third.ts", "export const third = 3;\n");
  r.repo.git("add", "third.ts");
  const third = row(page, "third.ts", "third = 3");
  await third.waitFor();
  await pick(third);
  await page.keyboard.press("a");
  await page.getByRole("textbox").pressSequentially("about third");

  // A flag on f2 that reaches the server after a save has replaced the hunk it was made on.
  let release: () => void = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  await page.route("**/api/comments", async (route) => {
    await held;
    await route.continue();
  });
  const f2 = bodyOf(page, "second.ts", "f2");
  await readAt(f2);
  // The open box goes with the pick, so the words about third stay behind with its line.
  await pick(f2);
  await page.getByRole("textbox").pressSequentially("f2 is late");
  await page.keyboard.press("Meta+Enter");
  const early = `export const early = 0;\n${fixed.replace("export const other = 0;\n", "")}`;
  second(`export const other = 0;\n${early}`);
  await row(page, "second.ts", "early = 0").waitFor();
  release();
  await page.locator("[data-thread-id]").waitFor();
  await page.unroute("**/api/comments");
  assert.deepEqual(await linesOf(r, "f2 is late"), [
    "export function f2() {\n",
    "  return null;\n",
  ]);
  const report = JSON.parse(await (await fetch(`${r.url}api/report?format=json`)).text()) as {
    body: string;
    newLine: number;
  }[];
  const on = await bodyOf(page, "second.ts", "f2").getAttribute("aria-label");
  assert.equal(
    String(report.find((i) => i.body.includes("f2 is late"))?.newLine),
    /(\d+)/.exec(on ?? "")?.[1],
    "the report names another line",
  );

  // Half a question on f5, the caret in the middle of it.
  const f5 = bodyOf(page, "second.ts", "f5");
  await readAt(f5);
  await pick(f5);
  await page.keyboard.press("a");
  const box = page.getByRole("textbox", { name: /^Ask about line/ });
  await box.pressSequentially("f5 must not go");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  // More lines go in above, which numbers every line of the file anew.
  second(
    `export const other = 0;\nexport const earlier = 1;\nexport const earliest = 2;\n${early}`,
  );
  await row(page, "second.ts", "earliest = 2").waitFor();
  await page.waitForTimeout(500);
  const header = row(page, "second.ts", "function f5(");
  const where = await top(header);
  const gap = async () => (await top(box)) - (await top(bodyOf(page, "second.ts", "f5")));
  const under = await gap();

  await commitAndSwap(r, [["first.ts", "third.ts"], ["second.ts"]]);
  await page.getByRole("region", { name: "New plan version" }).waitFor();
  await page.getByRole("status", { name: "Working draft" }).waitFor({ state: "detached" });
  await page.waitForTimeout(800);

  assert.equal(await box.inputValue(), "f5 must not go");
  assert.equal(await page.locator("textarea:focus").count(), 1, "focus left the box");
  assert.ok(Math.abs((await gap()) - under) < 8, "the box moved to another line");
  assert.ok(Math.abs((await top(header)) - where) <= 2, "the reader was moved");
  assert.equal(await page.getByText("the code changed").count(), 0);
  assert.equal(await page.locator("[data-fresh]").count(), 0, "lines flashed that did not change");
  assert.equal(await page.getByRole("button", { name: /^Changed / }).count(), 0);
  await page.keyboard.type("X");
  assert.equal(await box.inputValue(), "f5 must notX go");
  await page.keyboard.press("Meta+Enter");
  await box.waitFor({ state: "detached" });
  assert.deepEqual(await linesOf(r, "f5 must notX go"), [
    "export function f5() {\n",
    "  return null;\n",
  ]);

  // The new file went into the first commit: the page says so on the line that says the new
  // version arrived, and the index starts below it.
  const bar = page.getByRole("region", { name: "New plan version" });
  await bar.getByText(/now in commit 1/).waitFor();
  assert.match(
    (await bar.textContent()) ?? "",
    /^Plan v2 arrived\.\d+ lines? (is|are) now in commit 1\./,
  );
  assert.equal(await page.getByRole("region").filter({ hasText: "now in commit" }).count(), 1);
  const below = (await bar.boundingBox()) ?? { y: 0, height: Number.POSITIVE_INFINITY };
  const hide = page.getByRole("button", { name: "Hide index" });
  assert.ok((await top(hide)) >= below.y + below.height, "the bar covers the index");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await page.waitForFunction(`(() => {
    const at = document.querySelector('[data-path="third.ts"]')?.getBoundingClientRect();
    return at !== undefined && at.top > 0 && at.bottom < window.innerHeight;
  })()`);
  // The words left on its line are still there to be found.
  await pick(third);
  await page.keyboard.press("a");
  assert.equal(await page.getByRole("textbox", { name: /^Ask about/ }).inputValue(), "about third");
});

test("a focused row that moves to another commit keeps focus", async (t) => {
  const { r, page } = await open(t);
  r.repo.write("third.ts", "export const third = 3;\nexport const fourth = 4;\n");
  r.repo.git("add", "third.ts");
  const fourth = row(page, "third.ts", "fourth = 4");
  await fourth.waitFor();
  await fourth.focus();
  await commitAndSwap(r, [["first.ts", "third.ts"], ["second.ts"]]);
  await page.getByRole("region", { name: "New plan version" }).waitFor();
  await page.waitForTimeout(800);
  assert.match((await page.locator("[data-rid]:focus").textContent()) ?? "", /fourth = 4/);
});

test("words about a line or a file that goes are kept where the reader can see them", async (t) => {
  const { r, page } = await open(t);
  r.repo.write("third.ts", "export const third = 3;\n");
  r.repo.git("add", "third.ts");
  const third = row(page, "third.ts", "third = 3");
  await third.waitFor();
  await pick(third);
  await page.keyboard.press("a");
  await page.getByRole("textbox").pressSequentially("why a third file");
  r.repo.git("rm", "--quiet", "--force", "third.ts");
  const kept = page.getByRole("textbox", { name: /line was not found/ });
  await kept.waitFor();
  assert.equal(await kept.inputValue(), "why a third file");
  const box = await kept.boundingBox();
  assert.ok(box && box.y > 0 && box.y < 700, "the words are off screen");
});
