/** Commit messages in a real browser on a real server, with git read after each commit. */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { browserPage, top } from "./draft-browser.ts";
import type { Review, ReviewOptions } from "./draft-review.ts";

const browser = browserPage();
const BIN = fileURLToPath(new URL("../bin/follow-me.ts", import.meta.url));

const work = {
  base: { "first.ts": "export const start = 0;\n", "second.ts": "export const other = 0;\n" },
  tip: {
    "first.ts": "export const start = 0;\nexport const one = 1;\n",
    "second.ts": "export const other = 0;\nexport const two = 2;\n",
  },
};

const open = (t: TestContext, options: ReviewOptions = {}) =>
  browser(t, work.base, work.tip, { commits: [["first.ts"], ["second.ts"]], ...options });

const env = (r: Review) => ({ ...process.env, HOME: r.home, FOLLOW_ME_HOME: r.stateDir });

/** An agent listening, as the page sees one; resolves with what it printed when news comes. */
function listening(t: TestContext, r: Review): Promise<string> {
  const child = spawn(process.execPath, [BIN, "--no-open", "--wait", "60"], {
    cwd: r.repo.dir,
    env: env(r),
  });
  let said = "";
  child.stdout.on("data", (chunk) => {
    said += chunk;
  });
  t.after(() => void child.kill());
  return new Promise((resolve) => child.on("close", () => resolve(said)));
}

/** Sends each version as the agent does, one call each; `{ failed }` says why there is none. */
const suggest = (r: Review, id: string, versions: Record<string, string | { failed: string }>) => {
  for (const [key, version] of Object.entries(versions)) {
    const failed = typeof version === "string" ? [] : ["--fail", version.failed];
    const run = spawnSync(process.execPath, [BIN, "suggest", id, "--as", key, ...failed], {
      cwd: r.repo.dir,
      env: env(r),
      input: typeof version === "string" ? version : "",
      encoding: "utf8",
    });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  }
};

const commit = (page: Page, n: number) => page.locator(`#commit-${n}`);
/** The editor or versions lying over a commit, which are drawn apart from it. */
const layer = (page: Page, n: number) => page.locator(`[data-message-of="${n - 1}"]`);
const titleOfCommit = (page: Page, n: number) => commit(page, n).locator("h2").innerText();

const splitSays = (r: Review): string[] =>
  r.repo
    .git("log", "--reverse", "--format=%B%x00", "main..feat-split")
    .split("\0")
    .slice(0, -1)
    .map((m) => m.trim());

test("a message is edited in place, survives a reload, and one key takes it back", async (t) => {
  const { r, page } = await open(t);
  await commit(page, 1).locator("h2").click();
  const title = page.getByRole("textbox", { name: "Commit title" });
  const body = page.getByRole("textbox", { name: "Commit body" });
  await title.fill("Count from one");
  await body.fill("Because zero was taken.\n\nRefs: #9");

  // A reload in the middle of writing loses nothing.
  await page.reload();
  assert.equal(await title.inputValue(), "Count from one");
  assert.equal(await body.inputValue(), "Because zero was taken.\n\nRefs: #9");
  await body.press("ControlOrMeta+Enter");
  await commit(page, 1).getByText("draft message", { exact: true }).waitFor();
  await title.waitFor({ state: "detached" });
  assert.match(await titleOfCommit(page, 1), /Count from one/);
  await page.getByRole("status", { name: "Working draft" }).getByText("1 draft").waitFor();
  // Kept on the page only: git has what it had.
  assert.deepEqual(splitSays(r), ["commit 1", "commit 2"]);

  await page.locator("body").press("z");
  await commit(page, 1).getByText("draft message", { exact: true }).waitFor({ state: "detached" });
  assert.match(await titleOfCommit(page, 1), /commit 1/);
});

test("committing changed words rewrites the split alone, and the dialog says so", async (t) => {
  const { r, page } = await open(t);
  const before = r.repo.git("rev-parse", "feat");
  await commit(page, 2).locator("h2").click();
  await page.getByRole("textbox", { name: "Commit title" }).fill("Count to two");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("No file changed").waitFor();
  await dialog.getByText("gets no new commit").waitFor();
  await dialog.getByText("your new message", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Commit", exact: true }).click();
  await page.getByText("draft message", { exact: true }).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Commit", exact: true }).waitFor({ state: "detached" });
  const deadline = Date.now() + 10_000;
  while (splitSays(r).at(-1) !== "Count to two" && Date.now() < deadline) {
    await page.waitForTimeout(100);
  }
  assert.deepEqual(splitSays(r), ["commit 1", "Count to two"]);
  assert.equal(r.repo.git("rev-parse", "feat"), before, "the branch got a commit");
  assert.match(await titleOfCommit(page, 2), /Count to two/);
});

test("with no agent listening, Rewrite says so and editing still works", async (t) => {
  const { r, page } = await open(t);
  // The CLI's own hold on the page lasts half a minute; this is the agent saying it has stopped.
  await fetch(`${r.url}api/rest`, { method: "POST" });
  await page.getByRole("status").getByText("away").first().waitFor();
  await commit(page, 1).getByRole("button", { name: "Rewrite" }).click();
  await commit(page, 1).getByText("isn't listening").waitFor();
  assert.equal(await page.getByRole("group", { name: "Versions of this message" }).count(), 0);
  await commit(page, 1).getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Commit title" }).waitFor();
});

test("versions arrive in place, flip without moving what is below, and one is kept", async (t) => {
  const { r, page } = await open(t);
  const news = listening(t, r);
  await page.getByRole("status").getByText("listening").first().waitFor();

  // The press shows the versions' places at once, before the agent has been told.
  const answered = await page.evaluate(`new Promise((resolve) => {
    const from = performance.now();
    new MutationObserver((_, watch) => {
      if (!document.querySelector("[data-message-choices]")) return;
      watch.disconnect();
      requestAnimationFrame(() => resolve(performance.now() - from));
    }).observe(document.body, { childList: true, subtree: true });
    document.querySelector('#commit-1 [data-message-action="rewrite"]').click();
  })`);
  assert.ok(Number(answered) < 100, `the press took ${answered} ms to show`);
  const said = await news;
  const id = /\((q_[a-z2-7]{6})\)/.exec(said)?.[1];
  assert.ok(id, said);

  const group = page.getByRole("group", { name: "Versions of this message" });
  await group.getByText("Your agent is writing: 0 of 3 here").waitFor();
  const shown = group.locator("[data-shown]");
  suggest(r, id, { shorter: "Add one" });
  await shown.getByText("Add one").waitFor();
  const below = commit(page, 1).locator("[data-file-head]");
  suggest(r, id, { plainer: "Add the number one\n\nA longer body.\n\nIn three\nmore\nlines." });
  await group.getByText("2 of 3 here").waitFor();
  const where = await top(below);
  // Shorter is shown; right of it are Plainer, Why first (not written yet, so the message as it
  // stands) and Current.
  const presses = [
    ["ArrowRight", "Add the number one"],
    ["ArrowRight", "commit 1"],
    ["ArrowRight", "commit 1"],
    ["ArrowRight", "Add one"],
    ["ArrowLeft", "commit 1"],
  ] as const;
  for (const [key, words] of presses) {
    await page.keyboard.press(key);
    assert.equal((await shown.innerText()).split("\n")[0], words, `after ${key}`);
    assert.ok(Math.abs((await top(below)) - where) <= 1, `${key} moved the page`);
  }
  suggest(r, id, { why: { failed: "nothing says why" } });
  await group.getByRole("tab", { name: "Why first, not written" }).click();
  await shown.getByText("nothing says why").waitFor();

  await group.getByRole("tab", { name: "Shorter" }).click();
  await page.keyboard.press("Enter");
  await group.waitFor({ state: "detached" });
  await commit(page, 1).getByText("draft message", { exact: true }).waitFor();
  assert.match(await titleOfCommit(page, 1), /Add one/);
  // Keep is one press to take back.
  await page.locator("body").press("z");
  await commit(page, 1).getByText("draft message", { exact: true }).waitFor({ state: "detached" });
});

test("Escape drops every version and stops the request", async (t) => {
  const { r, page } = await open(t);
  const news = listening(t, r);
  await page.getByRole("status").getByText("listening").first().waitFor();
  await page.locator("body").press("r");
  const group = page.getByRole("group", { name: "Versions of this message" });
  await group.waitFor();
  await news;
  await page.keyboard.press("Escape");
  await group.waitFor({ state: "detached" });
  const state = JSON.parse((await r.state()).text);
  assert.deepEqual(state.messages.requests, []);
});

test("a new plan arriving under an open editor keeps the typed words", async (t) => {
  const { r, page } = await open(t);
  await commit(page, 1).locator("h2").click();
  const title = page.getByRole("textbox", { name: "Commit title" });
  await title.fill("My own words");

  // The agent rewrites the message and applies a new plan.
  const planned = JSON.parse(readFileSync(join(r.dir, "draft.json"), "utf8"));
  planned.commits[0].message = "the agent's words";
  writeFileSync(join(r.dir, "draft.json"), JSON.stringify(planned));
  const applied = r.run("apply");
  assert.equal(applied.code, 0, applied.out);

  await page.getByText("This message changed while you were writing").waitFor();
  assert.equal(await title.inputValue(), "My own words");
  await page.getByRole("button", { name: "See theirs" }).click();
  await page.getByText("the agent's words").waitFor();
});

test("someone else's branch offers neither Edit nor Rewrite", async (t) => {
  const { page } = await open(t, { stranger: true });
  await commit(page, 1).locator("h2").waitFor();
  assert.equal(await page.getByRole("button", { name: "Rewrite" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 0);
  await commit(page, 1).locator("h2").click();
  assert.equal(await page.getByRole("textbox", { name: "Commit title" }).count(), 0);
});

test("words typed while a save is on its way are not lost", async (t) => {
  const { page } = await open(t);
  await page.route("**/api/messages", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await commit(page, 1).locator("h2").click();
  const title = page.getByRole("textbox", { name: "Commit title" });
  await title.fill("First words");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await title.pressSequentially(" and more");
  // The header counts the save once it has landed.
  await page.getByRole("status", { name: "Working draft" }).getByText("1 draft").waitFor();
  await page.waitForTimeout(200);
  assert.equal(await title.inputValue(), "First words and more");
  // Saving again takes them, and then the editor closes.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await title.waitFor({ state: "detached" });
  assert.match(await titleOfCommit(page, 1), /First words and more/);
});

const lines = (n: number) =>
  Array.from({ length: n }, (_, i) => `Line ${i + 1} of why.`).join("\n");

for (const [width, long] of [
  [1440, false],
  [1440, true],
  [390, false],
  [390, true],
] as const) {
  test(`at ${width} with a ${long ? "20-line" : "one-line"} message, nothing below moves`, async (t) => {
    const said = long ? `Count the first\n\n${lines(20)}` : "Count the first";
    const { r, page } = await open(t, { messages: [said, "commit 2"] });
    await page.setViewportSize({ width, height: 800 });
    const news = listening(t, r);
    await page.waitForFunction(
      "fetch(location.href + 'api/state').then((r) => r.json()).then((s) => s.agent.listening)",
    );
    const below = commit(page, 1).locator("[data-file-head]");
    const next = commit(page, 2).locator("h2");
    await commit(page, 1).evaluate((el) => el.scrollIntoView());
    const at = async () => [Math.round(await top(below)), Math.round(await top(next))];
    // The page draws a body and its code a little after its headings: the baseline waits for both.
    if (long) await commit(page, 1).getByText("Line 20 of why.").waitFor();
    let before = await at();
    for (;;) {
      await page.waitForTimeout(250);
      const next = await at();
      if (next.join() === before.join()) break;
      before = next;
    }
    const still = async (when: string) =>
      assert.deepEqual(await at(), before, `${when} moved the page`);

    await commit(page, 1).getByRole("button", { name: "Rewrite" }).click();
    const group = page.getByRole("group", { name: "Versions of this message" });
    await group.waitFor();
    await still("opening");
    const id = /\((q_[a-z2-7]{6})\)/.exec(await news)?.[1] ?? "";
    suggest(r, id, { shorter: "Count one" });
    await group.getByText("1 of 3 here").waitFor();
    await still("the first version arriving");
    suggest(r, id, { plainer: `Count the number one\n\n${lines(25)}` });
    await group.getByText("2 of 3 here").waitFor();
    await still("a longer version arriving");
    suggest(r, id, {
      why: "A title that is long enough to wrap onto a second line on a phone\n\nWhy.",
    });
    await group.getByText("2 of 3 here").waitFor({ state: "detached" });
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("ArrowRight");
      await still(`flip ${i + 1}`);
    }
    await page.keyboard.press("Escape");
    await group.waitFor({ state: "detached" });
    await still("dropping");

    await commit(page, 1).getByRole("button", { name: "Rewrite" }).click();
    await group.waitFor();
    const again = /\((q_[a-z2-7]{6})\)/.exec(await listening(t, r))?.[1] ?? "";
    suggest(r, again, { plainer: `Count the number one\n\n${lines(25)}` });
    await group.getByText("1 of 3 here").waitFor();
    await page.keyboard.press("Enter");
    await group.waitFor({ state: "detached" });
    await commit(page, 1).getByText("draft message", { exact: true }).waitFor();
    await still("keeping a longer version");
    // The rest of what was kept is one press away.
    await commit(page, 1).getByRole("button", { name: "Show all of it" }).click();
    await commit(page, 1).getByText("Line 25 of why.").waitFor();
  });
}

test("words outlive the tab, an undo can be undone, and the dialog says what is not saved", async (t) => {
  const { page } = await open(t);
  await commit(page, 1).locator("h2").click();
  await page.getByRole("textbox", { name: "Commit title" }).fill("Half a thought");
  // A closed tab takes its sessionStorage with it; opening the review again must bring the words.
  await page.evaluate("sessionStorage.clear()");
  await page.reload();
  const second = page;
  const title = second.getByRole("textbox", { name: "Commit title" });
  assert.equal(await title.inputValue(), "Half a thought");

  await commit(second, 2).locator("h2").click();
  await layer(second, 2).getByRole("textbox", { name: "Commit title" }).fill("Count to two");
  await layer(second, 2).getByRole("button", { name: "Save", exact: true }).click();
  await second.getByRole("button", { name: "Commit", exact: true }).click();
  const dialog = second.getByRole("dialog");
  await dialog.getByText("your unsaved words are not in it").waitFor();
  await dialog.getByRole("button", { name: "Not yet" }).click();

  await second.locator("body").press("z");
  await commit(second, 2).getByText("draft message").waitFor({ state: "detached" });
  await second.locator("body").press("Shift+Z");
  await commit(second, 2).getByText("draft message", { exact: true }).waitFor();
  assert.match(await titleOfCommit(second, 2), /Count to two/);
});

const WRITTEN = "Café déjà vu: 日本語の説明 👩‍💻";
const WHY = "Überprüft — ça marche, می‌شود, 🚀.";

test("accents, Japanese and emoji show as written and reach git unchanged", async (t) => {
  const { r, page } = await open(t);
  const news = listening(t, r);
  await page.waitForFunction(
    "fetch(location.href + 'api/state').then((r) => r.json()).then((s) => s.agent.listening)",
  );
  await commit(page, 1).locator("h2").click();
  await page.getByRole("textbox", { name: "Commit title" }).fill(WRITTEN);
  await page.getByRole("textbox", { name: "Commit body" }).fill(WHY);
  await page.keyboard.press("ControlOrMeta+Enter");
  await commit(page, 1).getByText("draft message", { exact: true }).waitFor();
  assert.ok((await titleOfCommit(page, 1)).includes(WRITTEN));
  // The commit had no body, so the new one waits for its space rather than pushing the diff down.
  await commit(page, 1).getByRole("button", { name: "Show all of it" }).click();
  await commit(page, 1).getByText(WHY).waitFor();

  await commit(page, 2).getByRole("button", { name: "Rewrite" }).click();
  const id = /\((q_[a-z2-7]{6})\)/.exec(await news)?.[1] ?? "";
  suggest(r, id, { shorter: `${WRITTEN} 二\n\n${WHY}` });
  const group = page.getByRole("group", { name: "Versions of this message" });
  await group.locator("[data-shown]").getByText(`${WRITTEN} 二`).waitFor();
  await page.keyboard.press("Enter");
  await group.waitFor({ state: "detached" });

  await page.getByRole("button", { name: "Commit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(WRITTEN, { exact: true }).waitFor();
  await dialog.getByText(`${WRITTEN} 二`, { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Commit", exact: true }).click();
  await page.getByText("got no new commit").first().waitFor();
  const wanted = [`${WRITTEN}\n\n${WHY}`, `${WRITTEN} 二\n\n${WHY}`];
  assert.deepEqual(splitSays(r), wanted);
  // The bytes git holds are the text's own UTF-8, neither decoded nor encoded twice.
  const raw = execFileSync("git", ["cat-file", "commit", "feat-split"], { cwd: r.repo.dir });
  assert.ok(raw.includes(Buffer.from(`${WRITTEN} 二\n\n${WHY}\n`, "utf8")), raw.toString());
  await commit(page, 1).getByText(WHY).waitFor();
});

test("on a phone every message control is a finger's size", async (t) => {
  const { r, page } = await open(t);
  await page.setViewportSize({ width: 390, height: 800 });
  const news = listening(t, r);
  await page.waitForFunction(
    "fetch(location.href + 'api/state').then((r) => r.json()).then((s) => s.agent.listening)",
  );
  const big = async (name: string, within = commit(page, 1)) => {
    const box = await within.getByRole("button", { name, exact: true }).boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44, `${name}: ${JSON.stringify(box)}`);
  };
  await big("Rewrite");
  await big("Edit");
  await commit(page, 1).getByRole("button", { name: "Edit", exact: true }).click();
  await big("Save", layer(page, 1));
  await big("Cancel", layer(page, 1));
  await page.getByRole("textbox", { name: "Commit title" }).fill("Mine");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await commit(page, 1).getByText("draft message", { exact: true }).waitFor();
  await big("Take the message back");
  await commit(page, 1).getByRole("button", { name: "Rewrite" }).click();
  const id = /\((q_[a-z2-7]{6})\)/.exec(await news)?.[1] ?? "";
  await big("Show the version again", layer(page, 1));
  suggest(r, id, { shorter: "Count" });
  await page.getByRole("button", { name: "Keep", exact: true }).waitFor();
  await big("Keep", layer(page, 1));
  await big("Drop", layer(page, 1));
  for (const tab of await page.getByRole("tab").all()) {
    const box = await tab.boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44, JSON.stringify(box));
  }
});

type Planned = { message: string; units: string[] }[];

/** Applies the newest plan with its commits changed, as an agent would, and waits for the page. */
async function replan(r: Review, page: Page, edit: (commits: Planned) => Planned): Promise<void> {
  const names = readdirSync(join(r.dir, "plans"));
  const version = Math.max(...names.map((n) => Number(/^v(\d+)\.json$/.exec(n)?.[1] ?? 0)));
  const plan = JSON.parse(readFileSync(join(r.dir, `plans/v${version}.json`), "utf8"));
  const commits = edit(plan.commits);
  writeFileSync(join(r.dir, "draft.json"), JSON.stringify({ ...plan, commits, responses: [] }));
  const applied = r.run("apply");
  assert.equal(applied.code, 0, applied.out);
  await page
    .getByText(`v${version + 1}`)
    .first()
    .waitFor();
}

const wips = (commits: Planned): Planned => commits.map((c) => ({ ...c, message: "wip" }));

/** The file under each commit that an editor lies over. */
const editedFiles = (page: Page): Promise<unknown> =>
  page.evaluate(`[...document.querySelectorAll("[data-message-editor]")].map((e) =>
    document.querySelector('section[data-commit="' + e.dataset.messageOf + '"] [data-path]')
      .dataset.path)`);

for (const [name, change] of [
  ["the commits reversed", (c: Planned) => c.toReversed()],
  [
    "a new wip placed first",
    ([a, b]: Planned) => [
      { message: "wip", units: b?.units ?? [] },
      a ?? { message: "", units: [] },
    ],
  ],
] as const) {
  test(`with ${name}, an open editor goes where its commit went`, async (t) => {
    const { r, page } = await open(t);
    await replan(r, page, wips);
    await commit(page, 1).locator("h2").click();
    await page.getByRole("textbox", { name: "Commit title" }).fill("Mine, for first.ts");
    await replan(r, page, change);
    await page.getByText("your words moved here").waitFor();
    assert.deepEqual(await editedFiles(page), ["first.ts"]);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("textbox", { name: "Commit title" }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Commit", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Commit", exact: true }).click();
    await page.getByText("got no new commit").first().waitFor();
    const holds = r.repo.git("log", "--format=%s:", "--name-only", "main..feat-split");
    assert.match(holds, /Mine, for first\.ts:\n\nfirst\.ts/, holds);
  });
}

/** Whether the pointer would reach the element, or something lies over it. */
const uncovered = (page: Page, selector: string): Promise<unknown> =>
  page.evaluate(`(() => {
    const element = document.querySelector('${selector}');
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.left + 60, box.top + box.height / 2));
  })()`);

test("the versions take no more room than they need, hold their buttons still, and fold", async (t) => {
  const { r, page } = await open(t);
  await page.setViewportSize({ width: 390, height: 780 });
  const news = listening(t, r);
  await page.waitForFunction(
    "fetch(location.href + 'api/state').then((r) => r.json()).then((s) => s.agent.listening)",
  );
  await commit(page, 1).getByRole("button", { name: "Rewrite" }).click();
  const id = /\((q_[a-z2-7]{6})\)/.exec(await news)?.[1] ?? "";
  const keep = page.getByRole("button", { name: "Keep", exact: true });
  const sheet = page.locator("[data-message-choices]");
  // On a phone it is only its tabs until there is something to show.
  await sheet.waitFor();
  await keep.waitFor({ state: "hidden" });
  suggest(r, id, { shorter: "Count" });
  await keep.waitFor();
  const first = await keep.boundingBox();
  for (const [key, words] of [
    ["plainer", "Count up"],
    ["why", "Counting needs a one"],
  ] as const) {
    suggest(r, id, { [key]: words });
    await page.waitForTimeout(300);
    assert.deepEqual(await keep.boundingBox(), first, `Keep moved as ${key} arrived`);
  }
  const height = (await sheet.boundingBox())?.height ?? 0;
  assert.ok(height < 180, `a one-line version takes ${height}px`);

  // A long one scrolls; folding shows the code under it, and nothing of the page moves.
  const code = "#commit-1 [data-rid]";
  const where = await top(page.locator(code).first());
  await page.getByRole("button", { name: "Fold to see what is underneath" }).click();
  assert.equal(await uncovered(page, code), true, "the code is still covered");
  assert.equal(await top(page.locator(code).first()), where);
  await keep.waitFor({ state: "hidden" });
  await page.keyboard.press("h");
  await keep.waitFor();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("h");
  await page.getByRole("tab", { name: "Plainer" }).click();
  await keep.waitFor();
});

test("on a phone, a longer message than there is room for says so in sight", async (t) => {
  const { page } = await open(t);
  await page.setViewportSize({ width: 390, height: 780 });
  await commit(page, 1).getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Commit body" }).fill("A body where there was none.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const all = commit(page, 1).getByRole("button", { name: "Show all of it" });
  const box = await all.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
});

test("the cursor starts where the reader clicked", async (t) => {
  const { page } = await open(t);
  const title = commit(page, 1).locator("h2");
  const box = await title.boundingBox();
  assert.ok(box);
  await page.mouse.click(box.x + 2, box.y + box.height / 2);
  const focused = `[document.activeElement.getAttribute("aria-label"), document.activeElement.selectionStart]`;
  await page.getByRole("textbox", { name: "Commit title" }).waitFor();
  assert.deepEqual(await page.evaluate(focused), ["Commit title", 0]);
});

test("a click on a word said twice puts the cursor in the one clicked", async (t) => {
  const messages = ["Name it\n\ncall `send` then `send` again", "commit 2"];
  const { page } = await open(t, { messages });
  const box = await commit(page, 1).locator("code").nth(1).boundingBox();
  assert.ok(box);
  await page.mouse.click(box.x + 2, box.y + box.height / 2);
  await page.getByRole("textbox", { name: "Commit body" }).waitFor();
  const at = await page.evaluate("document.activeElement.selectionStart");
  assert.equal(at, "call `send` then `".length);
});

test("z keeps a refused step, and does nothing behind a dialog", async (t) => {
  const { page } = await open(t);
  for (const n of [1, 2]) {
    await commit(page, n).locator("h2").click();
    await page.getByRole("textbox", { name: "Commit title" }).fill(`Mine ${n}`);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("textbox", { name: "Commit title" }).waitFor({ state: "detached" });
  }
  await page.route(
    "**/api/messages",
    (route) => route.fulfill({ status: 500, body: '{"error":"not now"}' }),
    { times: 1 },
  );
  await page.locator("body").press("z");
  await page.getByText("not now").waitFor();
  await page.locator("body").press("z");
  await commit(page, 2).getByText("draft message").waitFor({ state: "detached" });
  assert.match(await titleOfCommit(page, 1), /Mine 1/, "the next z took another commit's words");

  await page.getByRole("button", { name: "Commit", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Commit", exact: true }).waitFor();
  await page.keyboard.press("z");
  await page.waitForTimeout(400);
  assert.match(await titleOfCommit(page, 1), /Mine 1/);
});

/** Applies reversed plans one after another, without waiting for the page to hear of them. */
function reversing(r: Review): { plan: () => void; done: () => Promise<void> } {
  let applying = Promise.resolve();
  const once = async () => {
    const names = readdirSync(join(r.dir, "plans"));
    const version = Math.max(...names.map((n) => Number(/^v(\d+)\.json$/.exec(n)?.[1] ?? 0)));
    const plan = JSON.parse(readFileSync(join(r.dir, `plans/v${version}.json`), "utf8"));
    const commits = plan.commits.toReversed();
    writeFileSync(join(r.dir, "draft.json"), JSON.stringify({ ...plan, commits, responses: [] }));
    const child = spawn(process.execPath, [BIN, "apply"], { cwd: r.repo.dir, env: env(r) });
    const code = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(code, 0);
  };
  return {
    plan: () => {
      applying = applying.then(once);
    },
    done: () => applying,
  };
}

test("what is typed, composed and all, is what there is, however plans arrive under it", async (t) => {
  const { r, page } = await open(t);
  await replan(r, page, wips);
  const news = listening(t, r);
  await page.waitForFunction(
    "fetch(location.href + 'api/state').then((r) => r.json()).then((s) => s.agent.listening)",
  );
  await commit(page, 2).getByRole("button", { name: "Rewrite" }).click();
  await news;
  await page.getByRole("tab", { name: "Current" }).waitFor();
  await commit(page, 1).getByRole("button", { name: "Edit", exact: true }).click();
  const title = page.getByRole("textbox", { name: "Commit title" });
  const body = page.getByRole("textbox", { name: "Commit body" });
  const plans = reversing(r);
  const seen = new Set<string | null>();
  const version = () => page.locator("[data-message-editor]").getAttribute("data-plan");

  /** A key at a time, at a steady pace, with a plan set off every so many. */
  const type = async (words: string) => {
    for (const [i, key] of [...words].entries()) {
      if (i % 20 === 4) plans.plan();
      await page.keyboard.type(key);
      await page.waitForTimeout(60);
      seen.add(await version());
    }
  };
  await title.fill("");
  await title.focus();
  const first = "Count from one, and say why in the title of the commit";
  await type(first);
  await plans.done();

  await body.fill("Before. After.");
  await body.focus();
  await page.evaluate("document.activeElement.setSelectionRange(8, 8)");
  await type("Typed in the middle of the body while plans arrive. ");

  // A character half composed when a plan lands finishes where it was.
  const cdp = await page.context().newCDPSession(page);
  const compose = (text: string) =>
    cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await compose("に");
  plans.plan();
  await plans.done();
  await page.waitForTimeout(600);
  await compose("にほん");
  await cdp.send("Input.insertText", { text: "日本" });
  await plans.done();
  await page.waitForTimeout(600);

  assert.ok(seen.size > 3, `only ${seen.size} plans landed while typing`);
  assert.equal(await title.inputValue(), first);
  assert.equal(
    await body.inputValue(),
    "Before. Typed in the middle of the body while plans arrive. 日本After.",
  );
  assert.deepEqual(await editedFiles(page), ["first.ts"]);
  assert.equal(
    await page.evaluate("document.activeElement.getAttribute('aria-label')"),
    "Commit body",
  );
  assert.equal(await page.getByRole("group", { name: "Versions of this message" }).count(), 1);
});

test("each tab has its own words, and a closed one gives its words back", async (t) => {
  const { r, page } = await open(t);
  const context = await page.context().browser()?.newContext();
  assert.ok(context);
  t.after(() => context.close());
  const tab = async () => {
    const opened = await context.newPage();
    await opened.goto(r.url);
    await opened.getByRole("heading", { name: "commit 2" }).waitFor();
    return opened;
  };
  const title = (on: Page) => on.getByRole("textbox", { name: "Commit title" });
  const lost = (on: Page) => on.getByRole("complementary", { name: "Messages with no commit" });

  const a = await tab();
  await commit(a, 1).getByRole("button", { name: "Edit", exact: true }).click();
  await title(a).fill("From the first tab");
  const b = await tab();
  await b.waitForTimeout(500);
  assert.equal(await title(b).count(), 0, "the second tab took the first one's editor");
  await commit(b, 1).getByRole("button", { name: "Edit", exact: true }).click();
  await title(b).fill("From the second tab");

  await replan(r, a, (commits) => commits.toReversed());
  await b.getByText("your words moved here").waitFor();
  assert.equal(await title(a).inputValue(), "From the first tab");
  assert.equal(await title(b).inputValue(), "From the second tab");
  assert.equal(await lost(a).count(), 0, "the other tab's words are listed as homeless");
  assert.equal(await lost(b).count(), 0, "the other tab's words are listed as homeless");

  // Thrown away in one tab, the other's stay, and come back when that tab has gone.
  await b.getByRole("button", { name: "Cancel", exact: true }).click();
  await b.getByRole("button", { name: "Discard", exact: true }).click();
  await a.close();
  await b.close();
  const c = await tab();
  await title(c).waitFor();
  assert.equal(await title(c).inputValue(), "From the first tab");
});

test("versions hidden under an editor come back over their commit after a plan", async (t) => {
  const { r, page } = await open(t);
  await replan(r, page, wips);
  const news = listening(t, r);
  await page.waitForFunction(
    "fetch(location.href + 'api/state').then((r) => r.json()).then((s) => s.agent.listening)",
  );
  await commit(page, 1).getByRole("button", { name: "Rewrite" }).click();
  await news;
  await page.locator("body").press("j");
  await commit(page, 1).locator("h2").click();
  const sheet = page.locator("[data-message-choices]");
  await sheet.waitFor({ state: "hidden" });
  await replan(r, page, (commits) => commits.toReversed());
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await sheet.waitFor();
  await page.waitForTimeout(300);
  const line = await commit(page, 2).locator("[data-message-line]").boundingBox();
  const box = await sheet.boundingBox();
  assert.ok(line && box && Math.abs(box.y - (line.y - 6)) < 4, JSON.stringify({ line, box }));
});

test("an editor whose commit is gone stays, keeps the typing and says so", async (t) => {
  const { r, page } = await open(t);
  await replan(r, page, wips);
  await commit(page, 2).getByRole("button", { name: "Edit", exact: true }).click();
  const title = page.getByRole("textbox", { name: "Commit title" });
  await title.fill("Half");
  // Both commits into one of the same title: neither can be said to be it.
  await replan(r, page, ([a, b]) => [
    { message: "wip", units: [...(a?.units ?? []), ...(b?.units ?? [])] },
  ]);
  await page.getByText("The new plan has no commit for these words").waitFor();
  await page.keyboard.type(" a thought");
  assert.equal(await title.inputValue(), "Half a thought");
  assert.ok(await page.getByRole("button", { name: "Save", exact: true }).isDisabled());
  assert.equal(await page.locator("[data-message-editor]").count(), 1);
});

test("the Commit dialog names the trailers no new message holds, until one does", async (t) => {
  const paired = "Co-Authored-By: Grace <grace@example.com>";
  const { page } = await open(t, {
    commits: [["first.ts", "prep.ts"], ["second.ts"]],
    beforeWork: (repo) =>
      repo.commit(`Get ready\n\nRefs: ABC-12\n${paired}`, { "prep.ts": "export const p = 1;\n" }),
  });
  const rewordFirst = async (message: string) => {
    await commit(page, 1).getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("textbox", { name: "Commit title" }).fill("First");
    await page.getByRole("textbox", { name: "Commit body" }).fill(message);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("textbox", { name: "Commit title" }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Commit", exact: true }).click();
    return page.getByRole("dialog");
  };
  let dialog = await rewordFirst("Without them.");
  const left = dialog.getByRole("region", { name: "Trailers left out" });
  await left.getByText(paired).waitFor();
  await left.getByText("Refs: ABC-12").waitFor();
  await left.getByText("Get ready").first().waitFor();
  await dialog.getByRole("button", { name: "Not yet" }).click();

  dialog = await rewordFirst(`With them.\n\nRefs: ABC-12\n${paired}`);
  await dialog.getByText("No file changed").waitFor();
  assert.equal(await dialog.getByRole("region", { name: "Trailers left out" }).count(), 0);
});

test("a long list of trailers left out is folded in the Commit dialog", async (t) => {
  const people = [1, 2, 3, 4, 5].map((n) => `Co-Authored-By: P${n} <p${n}@example.com>`);
  const { page } = await open(t, {
    commits: [["first.ts", "prep.ts"], ["second.ts"]],
    beforeWork: (repo) =>
      repo.commit(`Get ready\n\n${people.join("\n")}`, { "prep.ts": "export const p = 1;\n" }),
  });
  await commit(page, 1).getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Commit title" }).fill("First");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Commit", exact: true }).click();
  const left = page.getByRole("dialog").getByRole("region", { name: "Trailers left out" });
  await left.getByText("these 5 trailers").waitFor();
  assert.equal(await left.getByText(people[0] ?? "").isVisible(), false);
  await left.getByText("these 5 trailers").click();
  await left.getByText(people[4] ?? "").waitFor();
});
