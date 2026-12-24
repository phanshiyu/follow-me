import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  aComment,
  aCoverage,
  aGuardedState,
  aLongState,
  aReply,
  aState,
  HUNK,
} from "../test/factories.ts";
import { indexEntry } from "../test/pages.ts";
import { renderReview } from "../test/render.tsx";

afterEach(async () => {
  await page.viewport(1280, 900);
});

const chromeHeight = () =>
  document.querySelector("[data-chrome]")?.getBoundingClientRect().height ?? 0;
const stickyTop = () =>
  Number.parseFloat(
    getComputedStyle(document.querySelector("[data-running-head]") ?? document.body).top,
  );

test("a banner sits in the sticky chrome and the running heads stick below it", async () => {
  const { server } = await renderReview(aState());
  expect(chromeHeight()).toBe(52);
  server.push({ type: "ended", review: "/tmp/v1.json" });
  await expect.element(page.getByRole("alert")).toMatchTextContent("This review has ended");
  await expect.poll(chromeHeight).toBeGreaterThan(52);
  await expect.poll(stickyTop).toBe(chromeHeight());
});

test("once the review ends, Submit becomes the way to the hand-off", async () => {
  const { server } = await renderReview(aState());
  server.push({ type: "ended", review: "/tmp/v1.json" });
  // The server then closes the stream, which is the end and not a reconnect.
  server.drop();
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(page.getByText("Reconnecting…")).not.toBeInTheDocument();
  await page.getByRole("banner").getByRole("button", { name: "Open hand-off" }).click();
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
  const bar = page.getByRole("region", { name: "New plan version" });
  await expect.element(bar).toMatchTextContent(/Plan v2/);
  await expect.poll(chromeHeight).toBeGreaterThan(52);
  await bar.getByRole("button", { name: "Got it" }).click();
  await expect.element(bar).not.toBeInTheDocument();
  await expect.poll(chromeHeight).toBe(52);
});

test("on a phone the index gives way to the stack, and coverage moves into ⋯", async () => {
  await page.viewport(390, 844);
  await renderReview(aState(), (server) => server.on("GET", "/api/coverage", () => aCoverage()));
  // Hidden on a phone, so it is out of the accessibility tree too.
  await expect.element(page.getByRole("navigation", { name: "Index" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("banner").getByText("1 / 2", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/^Commit 1 of \d ·/)).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Submit review" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Coverage" })).not.toBeInTheDocument();
  expect(document.documentElement.scrollWidth).toBe(390);

  await page.getByRole("button", { name: "Page options" }).click();
  await expect
    .element(page.getByRole("menu").getByText("Tests ran 66% of changed lines"))
    .toBeVisible();
  await page.getByRole("menuitemcheckbox", { name: "Show coverage" }).click();
  expect(document.querySelector("[data-coverage]")).toBeNull();

  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await userEvent.keyboard("s");
  await expect.element(page.getByRole("menuitem", { name: /Guard add/ })).toBeVisible();
});

test("with the index open the header keeps ‹1/2› and the name links to every session", async () => {
  await renderReview(aState());
  await expect.element(page.getByRole("navigation", { name: "Index" })).toBeVisible();
  await expect.element(page.getByRole("banner").getByText("1 / 2", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/^Commit 1 of \d ·/)).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Next commit" })).toBeVisible();
  await expect.element(page.getByRole("link", { name: "follow-me" })).toHaveAttribute("href", "/");
});

test("the overview names the branch, shows progress per commit and carries on where reading stopped", async () => {
  await renderReview(aGuardedState());
  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toMatchTextContent("feature into main");
  await expect.element(page.getByText("plan v1", { exact: true })).toBeVisible();
  expect(document.title).toBe("feature · v1 · follow-me");
  const bars = page.getByRole("list", { name: "Commits" }).getByRole("button");
  await expect.poll(() => bars.all().length).toBe(8);

  await page.getByRole("checkbox", { name: "Viewed commit 1" }).click();
  const overview = page.getByRole("region", { name: "Branch" });
  await expect.element(overview.getByText("1 of 8 read")).toBeVisible();
  window.scrollTo(0, 0);
  await page.getByRole("button", { name: "Continue: commit 2" }).click();
  await expect
    .poll(() => document.getElementById("commit-2")?.getBoundingClientRect().top)
    .toBe(52);

  window.scrollTo(0, 0);
  await bars.nth(4).click();
  await expect
    .poll(() => document.getElementById("commit-5")?.getBoundingClientRect().top)
    .toBe(52);
});

test("after a plan swap, First answer goes to the carried thread the agent answered", async () => {
  const question = aComment({ body: "Why check a first?", replies: [aReply()] });
  await renderReview(
    aGuardedState({
      version: JSON.parse("2"),
      previous: {
        version: JSON.parse("1"),
        comments: [question],
        responses: [{ comment: question.id, status: "answered", note: "It fails fast." }],
      },
      carried: [
        {
          comment: question,
          unit: JSON.parse(JSON.stringify(HUNK)),
          offsets: null,
          changed: false,
          path: JSON.parse('"src/lib.js"'),
          newLine: 4,
        },
      ],
    }),
  );
  await expect.element(page.getByText("v2 answers your question")).toBeVisible();
  // The carried question is open in commit 2, so it counts there.
  await expect
    .element(page.getByRole("button", { name: /^2 · .* · 1 open thread/ }).first())
    .toBeVisible();
  await page.getByRole("button", { name: "First answer →" }).click();
  await expect
    .poll(() => {
      const card = document.querySelector(`[data-thread-id="${question.id}"]`);
      const box = card?.getBoundingClientRect();
      return box !== undefined && box.top >= 0 && box.bottom <= window.innerHeight;
    })
    .toBe(true);
});

const heading = (n: number) =>
  document.getElementById(`commit-${n}-heading`) ?? document.getElementById(`commit-${n}-title`);
const announced = () => document.querySelector("[data-announcer]")?.textContent ?? "";

test("j, k, n and the index take focus to the commit they land on", async () => {
  await renderReview(aGuardedState());
  // The whole branch is on the page before the first key.
  await expect.poll(() => heading(6)).not.toBeNull();
  await userEvent.keyboard("j");
  await expect.poll(() => document.activeElement).toBe(heading(2));
  await userEvent.keyboard("j");
  await expect.poll(() => document.activeElement).toBe(heading(3));
  await userEvent.keyboard("k");
  await expect.poll(() => document.activeElement).toBe(heading(2));
  await page
    .getByRole("navigation", { name: "Index" })
    .getByRole("button", { name: /^6 · / })
    .click();
  await expect.poll(() => document.activeElement).toBe(heading(6));
  // A click from the index glides there, which a slow runner takes a while to finish.
  await expect
    .poll(() => document.getElementById("commit-6")?.getBoundingClientRect().top, {
      timeout: 4000,
    })
    .toBe(52);
});

test("the first Tab offers a skip to the first commit", async () => {
  await renderReview(aState());
  await userEvent.tab();
  const skip = page.getByRole("button", { name: "Skip to the first commit" });
  await expect.element(skip).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => document.activeElement).toBe(heading(1));
});

test("u and U step through open threads both ways, saying which one of how many", async () => {
  await renderReview(
    aGuardedState({
      comments: [
        aComment({ id: JSON.parse('"c_aaaaaa"'), body: "First" }),
        aComment({
          id: JSON.parse('"c_bbbbbb"'),
          body: "Second",
          anchor: { kind: "message", commit: 5 },
        }),
      ],
    }),
  );
  const focusedThread = () => document.activeElement?.getAttribute("data-thread-id");
  await userEvent.keyboard("u");
  await expect.element(page.getByText("Thread 1 of 2")).toBeVisible();
  await expect.poll(focusedThread).toBe("c_aaaaaa");
  await userEvent.keyboard("u");
  await expect.poll(focusedThread).toBe("c_bbbbbb");
  await expect.poll(announced).toBe("Thread 2 of 2");
  await userEvent.keyboard("U");
  await expect.poll(focusedThread).toBe("c_aaaaaa");
  await userEvent.keyboard("U");
  await expect.poll(focusedThread).toBe("c_bbbbbb");
});

test("marking a commit viewed says so and names the next one", async () => {
  await renderReview(aState());
  await page.getByRole("checkbox", { name: "Viewed commit 1" }).click();
  await expect.poll(announced).toBe("Viewed. Next: commit 2 of 2.");
});

test("after the last commit a card says where the review stands, and all viewed is a moment", async () => {
  await renderReview(aState());
  const end = page.getByRole("complementary", { name: "End of the branch" });
  await expect.element(end.getByRole("heading", { name: "That's the whole branch" })).toBeVisible();
  await expect.element(end.getByText("0 of 2 read")).toBeVisible();
  await end.getByRole("button", { name: /^Next unread: commit 1/ }).click();
  await expect.poll(() => document.activeElement).toBe(heading(1));

  await page.getByRole("checkbox", { name: "Viewed commit 1" }).click();
  await page.getByRole("checkbox", { name: "Viewed commit 2" }).click();
  await expect.element(end.getByRole("heading", { name: "All 2 read" })).toBeVisible();
  await expect.poll(announced).toBe("All 2 commits viewed. Submit when you're ready.");
  await expect
    .element(page.getByRole("region", { name: "Branch" }).getByText("All 2 read"))
    .toBeVisible();
  await end.getByRole("button", { name: "Finish and submit" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
});

test("the last commit can still scroll to the top with the finish card under it", async () => {
  await renderReview(aState());
  await userEvent.keyboard("j");
  await expect
    .poll(() => document.getElementById("commit-2")?.getBoundingClientRect().top)
    .toBe(52);
});

test("a first-run tip says how to start, and leaves after the first pick for good", async () => {
  const { screen } = await renderReview(aState());
  const tip = page.getByRole("complementary", { name: "Getting started" });
  await expect.element(tip).toMatchTextContent(/Click a line number or select code/);
  const row = page
    .getByRole("listbox", { name: "Rows of src/lib.js" })
    .nth(1)
    .getByRole("option", { name: /^Added 4/ })
    .element();
  if (!(row instanceof HTMLElement)) throw new Error("a row is an element");
  row.focus();
  await userEvent.keyboard(" ");
  await expect.element(tip).not.toBeInTheDocument();
  await screen.unmount();
  await renderReview(aState());
  await expect.element(page.getByText(/^Click a line number/)).not.toBeInTheDocument();
});

test("the first-run tip waits for a drag to end, so the rows stay under the pointer", async () => {
  await renderReview(aState());
  const tip = page.getByRole("complementary", { name: "Getting started" });
  await expect.element(tip).toBeVisible();
  const rows = page.getByRole("listbox", { name: "Rows of src/lib.js" }).nth(1);
  const from = rows.getByRole("option", { name: /^Context 3: export function add/ });
  const to = rows.getByRole("option", { name: /^Added 5: assertNumber\(b\)/ });
  const half = (el: Element) => el.getBoundingClientRect().height / 2;
  await userEvent.dragAndDrop(from, to, {
    sourcePosition: { x: 10, y: half(from.element()) },
    targetPosition: { x: 10, y: half(to.element()) },
  });
  await expect.element(from).toHaveAttribute("aria-selected", "true");
  await expect.element(to).toHaveAttribute("aria-selected", "true");
  await expect.element(tip).not.toBeInTheDocument();
});

test("single-key shortcuts can be turned off in ⋯, and the theme chosen there sticks", async () => {
  await renderReview(aState());
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Single-key shortcuts" }).click();
  await userEvent.keyboard("?");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await userEvent.keyboard("j");
  await expect.poll(() => document.activeElement).not.toBe(heading(2));

  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitemradio", { name: "Dark" }).click();
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  expect(localStorage.getItem("follow-me:theme")).toBe("dark");
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitemradio", { name: "Light" }).click();
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitem", { name: /Keyboard shortcuts/ }).click();
  await expect.element(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await expect
    .element(page.getByText("Single-key shortcuts are off; turn them on in the ⋯ menu."))
    .toBeVisible();
});

test("while the tab is hidden and the agent has said something new, the icon carries a dot", async () => {
  const link = document.createElement("link");
  link.rel = "icon";
  link.href = "/favicon.svg";
  document.head.append(link);
  const { server } = await renderReview(aState({ comments: [aComment()] }));
  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  document.dispatchEvent(new Event("visibilitychange"));
  server.push({ type: "reply", commentId: JSON.parse('"c_aaaaaa"'), reply: aReply() });
  await expect.poll(() => link.getAttribute("href")).toBe("/favicon-unread.svg");
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => link.getAttribute("href")).toBe("/favicon.svg");
  link.remove();
});

test("the header says whether the agent is listening, once the server says", async () => {
  const { server } = await renderReview(aState());
  const banner = page.getByRole("banner");
  await expect.element(banner.getByText("Agent listening")).not.toBeInTheDocument();
  server.presence(true);
  await expect.element(banner.getByText("Agent listening")).toBeInTheDocument();
  server.presence(false);
  await expect.element(banner.getByText("Agent away")).toBeInTheDocument();
});

test("once the review ends, a thread's Reply and Resolve say why they do nothing", async () => {
  const { server } = await renderReview(aState({ comments: [aComment({ replies: [aReply()] })] }));
  const reply = page
    .getByRole("article", { name: "Question thread" })
    .getByRole("button", { name: "Reply" });
  await expect.element(reply).not.toHaveAttribute("aria-disabled");
  server.push({ type: "ended", review: "/tmp/v1.json" });
  await expect.element(reply).toHaveAttribute("aria-disabled", "true");
  await reply.click({ force: true });
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
  const resolve = page
    .getByRole("article", { name: "Question thread" })
    .getByRole("button", { name: "Resolve" });
  await expect.element(resolve).toHaveAttribute("aria-disabled", "true");
});

test("a jump still gliding does not take the reader back after a later one", async () => {
  await renderReview(aLongState());
  const chrome = () => document.querySelector("[data-chrome]")?.getBoundingClientRect().height ?? 0;
  const top = () => document.getElementById("commit-2")?.getBoundingClientRect().top ?? 0;
  // A click glides to commit 4; on the way, a jump without a glide, as a key makes, goes to 2.
  await indexEntry(/^4 · Step 4/).click();
  const second = indexEntry(/^2 · Guard add/).element();
  if (!(second instanceof HTMLElement)) throw new Error("commit 2's entry");
  second.click();
  await new Promise((done) => setTimeout(done, 900));
  expect(Math.abs(top() - chrome())).toBeLessThan(2);
});
