/**
 * The whole loop on a real server and browser: the agent saves, the reader commits from the page,
 * carries on and commits again. Each commit of the split is compared, in git, with what the page
 * showed for it.
 */
import assert from "node:assert/strict";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Page } from "playwright";
import { browserPage, row } from "./draft-browser.ts";
import type { Review } from "./draft-review.ts";

const browser = browserPage();

const numbered = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `export const ${name}${i} = ${i};\n`).join("");

const base = { "first.ts": "export const start = 0;\n", "second.ts": "export const other = 0;\n" };
const tip = {
  "first.ts": `export const start = 0;\n${numbered("one", 6)}`,
  "second.ts": `export const other = 0;\n${numbered("two", 6)}`,
};

const open = (t: TestContext) => browser(t, base, tip, { commits: [["first.ts"], ["second.ts"]] });

type Changes = readonly string[];

/** The added and removed lines the page shows in each commit, as "path +words". */
async function shown(page: Page, commits: number): Promise<Changes[]> {
  const all: Changes[] = [];
  for (let n = 1; n <= commits; n++) {
    const section = page.locator(`#commit-${n}`);
    await section.scrollIntoViewIfNeeded();
    await section.locator("[data-rid][data-op] [data-code]").first().waitFor();
    const lines = await section.locator("[data-path] [data-rid][data-op]").evaluateAll((rows) =>
      rows.map((element) => {
        const path = element.closest("[data-path]")?.getAttribute("data-path") ?? "";
        const words = element.querySelector("[data-code]")?.textContent ?? "";
        return `${path} ${element.getAttribute("data-op")}${words.trimEnd()}`;
      }),
    );
    all.push(lines.sort());
  }
  return all;
}

/** The same of each commit git has on the split, oldest first. */
function written(r: Review): Changes[] {
  const commits = r.repo.git("rev-list", "--reverse", "main..feat-split").trim().split("\n");
  return commits.map((sha) => {
    const patch = r.repo.git("show", "--format=", "--no-renames", "-U3", sha);
    let path = "";
    const lines: string[] = [];
    for (const line of patch.split("\n")) {
      if (line.startsWith("diff --git ")) path = line.slice(line.lastIndexOf(" b/") + 3);
      else if (/^(\+\+\+|---) /.test(line)) continue;
      else if (/^[+-]/.test(line)) lines.push(`${path} ${line.trimEnd()}`);
    }
    return lines.sort();
  });
}

const commitButton = (page: Page) => page.getByRole("button", { name: "Commit", exact: true });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Commit the draft" });
const bar = (page: Page) => page.getByRole("region", { name: "The commit" });

/** Presses Commit in the dialog and says how long until the page said it was done, in ms. */
async function press(page: Page, said: RegExp): Promise<number> {
  const from = Date.now();
  await dialog(page).getByRole("button", { name: "Commit", exact: true }).click();
  await bar(page).getByText(said).waitFor();
  return Date.now() - from;
}

test("the draft is committed as the page shows it, twice, with a failed try between", async (t) => {
  const { r, page } = await open(t);
  r.repo.write("first.ts", tip["first.ts"].replace("one2 = 2", "one2 = 22"));
  r.repo.write("second.ts", tip["second.ts"].replace("two3 = 3", "two3 = 33"));
  r.repo.write("third.ts", "export const third = 3;\n");
  r.repo.git("add", "third.ts");
  await row(page, "third.ts", "third = 3").waitFor();
  await row(page, "second.ts", "two3 = 33").waitFor();
  const read = await shown(page, 3);
  assert.deepEqual(read[2], ["third.ts +export const third = 3;"]);
  assert.ok(read[0]?.includes("first.ts +export const one2 = 22;"), read[0]?.join("\n"));
  const head = () => r.repo.git("rev-parse", "feat").trim();
  const before = head();

  // A hook says no: the page says why, nothing moved, and the answers are still there.
  const hook = join(r.repo.dir, ".git", "hooks", "pre-commit");
  writeFileSync(hook, "#!/bin/sh\necho 'lint found a problem' >&2\nexit 1\n");
  chmodSync(hook, 0o755);
  await commitButton(page).click();
  const message = dialog(page).getByRole("textbox", { name: "Message of the new commit" });
  assert.equal(await message.inputValue(), "Add third.ts");
  await message.fill("Add the third file");
  await press(page, /Not finished: your pre-commit hook failed: lint found a problem/);
  assert.equal(head(), before);

  rmSync(hook);
  await bar(page).getByRole("button", { name: "Try again" }).click();
  assert.equal(await message.inputValue(), "Add the third file");
  const first = await press(page, /Committed on feat\. feat-split has 3 commits\./);
  t.diagnostic(`first finish: ${first} ms from the press to done`);

  assert.deepEqual(written(r), read);
  assert.equal(head() === before, false);
  assert.equal(r.repo.git("status", "--porcelain"), "");
  await page.getByRole("heading", { name: "Add the third file" }).waitFor();
  await page.getByRole("status", { name: "Working draft" }).waitFor({ state: "detached" });
  assert.deepEqual(await shown(page, 3), read);
  // Where the lines went was the reader's own choice, so the strip does not tell them of it.
  assert.equal(await bar(page).textContent(), "Committed on feat. feat-split has 3 commits.Got it");

  // Another round: only the new change is drafted, and it goes into its commit.
  r.repo.write("second.ts", tip["second.ts"].replace("two3 = 3", "two3 = 333"));
  await row(page, "second.ts", "two3 = 333").waitFor();
  const draft = page.getByRole("status", { name: "Working draft" });
  assert.match((await draft.textContent()) ?? "", /^1 /);
  const reread = await shown(page, 3);
  await commitButton(page).click();
  await dialog(page).getByText("fixes in second.ts").waitFor();
  assert.equal(await dialog(page).getByText("as you read it").count(), 2);
  assert.equal(await dialog(page).getByRole("textbox").count(), 0);
  const second = await press(page, /Committed on feat/);
  t.diagnostic(`second finish: ${second} ms from the press to done`);
  assert.deepEqual(written(r), reread);
  assert.equal(
    r.repo.git("log", "--format=%s", `${before}..feat`),
    "Apply review fixes\nApply review fixes\n",
  );
});

test("files the page only names are committed or left out as the reader says", async (t) => {
  const binary = { ...base, "data.bin": "a\u0000b" };
  const { r, page } = await browser(t, binary, tip, { commits: [["first.ts"], ["second.ts"]] });
  r.repo.write("data.bin", "a\u0000c");
  r.repo.write("first.ts", tip["first.ts"].replace("one2 = 2", "one2 = 22"));
  r.repo.write("notes.txt", "mine\n");
  r.repo.write(".env", "TOKEN=x\n");
  await row(page, "first.ts", "one2 = 22").waitFor();
  await page.getByText("notes.txt").waitFor();
  await commitButton(page).click();
  const commit = dialog(page).getByRole("button", { name: "Commit", exact: true });
  assert.equal(await commit.isDisabled(), true);
  await dialog(page).getByRole("checkbox", { name: "Leave them out" }).click();
  assert.equal(await commit.isDisabled(), true);
  // A binary file no commit has: once it goes in, the dialog asks which commit.
  await dialog(page).getByRole("radio", { name: "commit it" }).click();
  await dialog(page)
    .getByRole("radio", { name: /commit 1 ·/ })
    .click();
  await press(page, /Committed on feat\. feat-split has 2 commits\./);
  assert.equal(r.repo.git("status", "--porcelain"), "?? .env\n?? notes.txt\n");
  assert.match(written(r)[0]?.join("\n") ?? "", /one2 = 22/);
  assert.equal(r.repo.git("show", "feat-split~1:data.bin"), "a\u0000c");
});

const commitIn = (page: Page) => dialog(page).getByRole("button", { name: "Commit", exact: true });

test("a save behind the open dialog stops the commit until the reader has looked", async (t) => {
  const { r, page } = await open(t);
  r.repo.write("first.ts", tip["first.ts"].replace("one2 = 2", "one2 = 22"));
  await row(page, "first.ts", "one2 = 22").waitFor();
  const before = r.repo.git("rev-parse", "feat");
  await commitButton(page).click();
  assert.equal(await commitIn(page).isEnabled(), true);
  r.repo.write("second.ts", tip["second.ts"].replace("two3 = 3", "two3 = 33"));
  await dialog(page)
    .getByText(/second\.ts changed since you opened this/)
    .waitFor();
  assert.equal(await commitIn(page).isDisabled(), true);
  assert.equal(r.repo.git("rev-parse", "feat"), before);
  await dialog(page).getByRole("button", { name: "Look at the page" }).click();
  await dialog(page).waitFor({ state: "detached" });
  await commitButton(page).click();
  await press(page, /Committed on feat/);
});

test("submitting with uncommitted fixes says so and offers to commit them", async (t) => {
  const { r, page } = await open(t);
  r.repo.write("first.ts", tip["first.ts"].replace("one2 = 2", "one2 = 22"));
  await row(page, "first.ts", "one2 = 22").waitFor();
  await page.locator("[data-submit]").first().click();
  const submit = page.getByRole("dialog", { name: "Submit review" });
  await submit.getByText(/not committed yet/).waitFor();
  assert.equal(await submit.getByText(/looks good/).count(), 0);
  await submit.getByRole("button", { name: "Commit the fixes" }).click();
  await dialog(page).waitFor();
});

test("a split that fails after the commit is written again from the strip", async (t) => {
  const { r, page } = await open(t);
  r.repo.write("first.ts", tip["first.ts"].replace("one2 = 2", "one2 = 22"));
  await row(page, "first.ts", "one2 = 22").waitFor();
  const hook = join(r.repo.dir, ".git", "hooks", "reference-transaction");
  const refuse = 'grep -q " refs/heads/feat-split$" && [ "$1" = prepared ] && exit 1; exit 0';
  writeFileSync(hook, `#!/bin/sh\n${refuse}\n`, { mode: 0o755 });
  await commitButton(page).click();
  await press(page, /feat has the new commit\. feat-split was not written/);
  const made = r.repo.git("rev-parse", "feat");
  rmSync(hook);
  await bar(page).getByRole("button", { name: "Try again" }).click();
  await bar(page)
    .getByText(/feat-split has 2 commits/)
    .waitFor();
  assert.equal(r.repo.git("rev-parse", "feat"), made);
  assert.match(written(r)[0]?.join("\n") ?? "", /one2 = 22/);
});
