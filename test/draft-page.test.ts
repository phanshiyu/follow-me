/** The page in a real browser on a real server, while files are saved under the reader. */
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Locator } from "playwright";
import { browserPage, pick, readAt, row, top } from "./draft-browser.ts";
import type { Review } from "./draft-review.ts";

const browser = browserPage();

const numbered = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `export const ${name}${i} = ${i};\n`).join("");

const work = {
  base: { "first.ts": "export const start = 0;\n", "second.ts": "export const other = 0;\n" },
  tip: {
    "first.ts": `export const start = 0;\n${numbered("first", 40)}`,
    "second.ts": `export const other = 0;\n${numbered("second", 40)}`,
  },
};

const open = (t: TestContext) =>
  browser(t, work.base, work.tip, { commits: [["first.ts"], ["second.ts"]] });

/** The file as planned with some of its lines said otherwise, or gone when null. */
function saved(r: Review, path: "first.ts" | "second.ts", edits: Record<string, string | null>) {
  let text = work.tip[path];
  for (const [from, to] of Object.entries(edits)) {
    assert.ok(text.includes(from), from);
    text = text.replace(from, to ?? "");
  }
  r.repo.write(path, text);
}

const added = (count: number) => numbered("added", count);

test("a fix that lands while a comment is typed leaves the caret, the words and the reader", async (t) => {
  const { r, page } = await open(t);
  const line = row(page, "second.ts", "second20 = 20");
  await readAt(line);
  await pick(line);
  await page.keyboard.press("a");
  const box = page.getByRole("textbox");
  await box.pressSequentially("why this");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  const above = row(page, "second.ts", "second17 = 17");
  const where = await top(above);

  // Lines arrive in the commit above, and the line being asked about changes.
  saved(r, "first.ts", { "export const first0 = 0;\n": `${added(12)}export const first0 = 0;\n` });
  saved(r, "second.ts", { "second20 = 20": "second20 = 2000" });
  await row(page, "second.ts", "second20 = 2000").waitFor();
  await row(page, "first.ts", "added11 = 11").waitFor({ state: "attached" });

  assert.ok(Math.abs((await top(above)) - where) <= 1, "the reader was moved");
  assert.equal(await box.inputValue(), "why this");
  assert.equal(await page.locator("textarea:focus").count(), 1);
  await page.keyboard.type("X");
  assert.equal(await box.inputValue(), "whyX this");
  await page.getByText("the code changed").waitFor();

  // The line itself goes while the words are still being typed: the box moves to its neighbour.
  saved(r, "second.ts", { "export const second20 = 20;\n": null });
  await row(page, "second.ts", "second20 = ").waitFor({ state: "detached" });
  await page.waitForTimeout(200);
  assert.equal(await box.inputValue(), "whyX this");
  assert.equal(await page.locator("textarea:focus").count(), 1);
  await page.keyboard.type("Y");
  assert.equal(await box.inputValue(), "whyXY this");
  assert.ok(Math.abs((await top(above)) - where) <= 1, "the reader was moved");
});

test("a change that lands above is a press away, and the page waits for the press", async (t) => {
  const { r, page } = await open(t);
  const reading = row(page, "second.ts", "second30 = 30");
  await readAt(reading);
  const where = await top(reading);
  saved(r, "first.ts", { "export const first0 = 0;\n": `${added(8)}export const first0 = 0;\n` });
  const pill = page.getByRole("button", { name: "Changed above" });
  await pill.waitFor();
  assert.ok(Math.abs((await top(reading)) - where) <= 1, "the reader was moved");
  await pill.click();
  await page.waitForFunction(`(() => {
    const at = document.querySelector("[data-fresh]")?.getBoundingClientRect();
    return at !== undefined && at.top > 0 && at.bottom < window.innerHeight;
  })()`);
  assert.equal(await pill.count(), 0);
});

test("a comment follows its line, keeps its reply box open and says when the code changed", async (t) => {
  const { r, page } = await open(t);
  const line = row(page, "second.ts", "second5 = 5");
  await readAt(line);
  await pick(line);
  await page.keyboard.press("f");
  await page.getByRole("textbox").pressSequentially("too small");
  await page.keyboard.press("Meta+Enter");
  await page.getByRole("textbox").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Reply" }).click();
  await page.getByRole("textbox", { name: "Reply" }).pressSequentially("half a rep");

  const thread = page.locator("[data-thread-id]");
  /** How far the thread sits from its row, which the margin keeps beside it. */
  const gap = async (of: Locator) => (await top(thread)) - (await top(of));
  await page.waitForTimeout(400);
  const beside = await gap(line);
  // Rows come in above it: it stays under its own line.
  saved(r, "second.ts", {
    "export const second0 = 0;\n": `${added(3)}export const second0 = 0;\n`,
  });
  await row(page, "second.ts", "added2 = 2").waitFor();
  await page.waitForTimeout(400);
  assert.ok(Math.abs((await gap(line)) - beside) < 8, "the thread left its line");
  assert.equal(await page.getByText("code changed").count(), 0);
  // Its words edited where it sits now, it still knows which line it is about.
  await page.getByRole("button", { name: "Your comment" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await page.getByRole("textbox", { name: "Edit your flag" }).pressSequentially(" at all");
  await page.keyboard.press("Meta+Enter");
  await page.getByText("too small at all").waitFor();

  saved(r, "second.ts", { "export const second5 = 5;\n": null });
  await line.waitFor({ state: "detached" });
  await thread.getByText("code changed").waitFor();
  const reply = page.getByRole("textbox", { name: "Reply" });
  assert.equal(await reply.inputValue(), "half a rep");
  // It sits by a neighbour of the line that went.
  const near = row(page, "second.ts", "second6 = 6");
  await page.waitForTimeout(400);
  assert.ok(Math.abs((await gap(near)) - beside) < 24, "the thread went far from its line");
});

test("another branch checked out pauses the draft and keeps what was last seen", async (t) => {
  const { r, page } = await open(t);
  saved(r, "first.ts", { "first3 = 3": "first3 = 3000" });
  await row(page, "first.ts", "first3 = 3000").waitFor();
  r.repo.git("switch", "--quiet", "-c", "elsewhere");
  await page.getByRole("status", { name: "Working draft" }).getByText("paused").waitFor();
  assert.equal(await row(page, "first.ts", "first3 = 3000").count(), 1);
});

test("a drawing asked for on a saved line stays with it when the line is saved again", async (t) => {
  const { r, page } = await open(t);
  saved(r, "second.ts", { "second8 = 8": "second8 = 800" });
  const line = row(page, "second.ts", "second8 = 800");
  await readAt(line);
  await pick(line);
  await page.keyboard.press("d");
  const thread = page.locator("[data-thread-id]");
  await thread.waitFor();
  await page.waitForTimeout(400);
  const beside = (await top(thread)) - (await top(line));
  saved(r, "second.ts", { "second8 = 8": "second8 = 8000" });
  const again = row(page, "second.ts", "second8 = 8000");
  await again.waitFor();
  await page.waitForTimeout(400);
  assert.ok(Math.abs((await top(thread)) - (await top(again)) - beside) < 8, "the thread was lost");
});
