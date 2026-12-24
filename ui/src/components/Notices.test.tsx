import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { saveSet } from "../lib/storage.ts";
import { aComment, aLongState, aReply, aState } from "../test/factories.ts";
import { goToCommit } from "../test/pages.ts";
import { renderReview } from "../test/render.tsx";
import { Toast } from "./Toast.tsx";

const thread = () => page.getByRole("article", { name: "Question thread" });
const agentReply = {
  type: "reply" as const,
  commentId: JSON.parse('"c_aaaaaa"'),
  reply: aReply({ id: JSON.parse('"r_cccccc"'), body: "Because a is read first, always." }),
};

/** The page scrolled to the last commit, so the thread under commit 2 is out of sight. */
async function awayFromThread() {
  const rendered = await renderReview(aLongState({ comments: [aComment()] }));
  await goToCommit(/^8 · Step 8/);
  return rendered;
}

const inView = () => {
  const box = thread().element().getBoundingClientRect();
  return box.top >= 44 && box.bottom <= window.innerHeight;
};

test("an agent reply toasts where it landed and counts as new; View jumps to the thread", async () => {
  const { server } = await awayFromThread();
  expect(inView()).toBe(false);

  server.push(agentReply);

  const toast = page.getByRole("article", { name: "Notification" });
  await expect.element(toast.getByText("Agent replied", { exact: true })).toBeVisible();
  await expect.element(toast.getByText("src/lib.js:4", { exact: true })).toBeVisible();
  await expect.element(toast.getByText("Because a is read first, always.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "1 new from the agent" })).toBeVisible();

  await toast.getByRole("button", { name: "View" }).click();
  await expect.poll(inView).toBe(true);
  await expect.element(thread()).toHaveClass(/thread-flash/);
  await expect.element(toast).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: /new from the agent/ }))
    .not.toBeInTheDocument();
});

test("the badge lists each unseen reply and clicking one jumps and marks it seen", async () => {
  const { server } = await awayFromThread();
  server.push(agentReply);
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await page.getByRole("button", { name: "1 new from the agent" }).click();
  await page.getByRole("menuitem", { name: /Agent replied on src\/lib.js:4/ }).click();
  await expect.poll(inView).toBe(true);
  await expect
    .element(page.getByRole("button", { name: /new from the agent/ }))
    .not.toBeInTheDocument();
});

test("the reviewer's own reply makes no toast", async () => {
  const { server } = await awayFromThread();
  server.push({ ...agentReply, reply: aReply({ author: "reviewer" }) });
  // Once the words are in the thread the event has been handled, so a toast would be up.
  await expect.element(thread().getByText("is read first", { exact: false })).toBeInTheDocument();
  expect(page.getByRole("article", { name: "Notification" }).elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: /new from the agent/ }).elements()).toHaveLength(0);
});

test("a thread scrolled into view counts as seen", async () => {
  const { server } = await awayFromThread();
  server.push(agentReply);
  await expect.element(page.getByRole("button", { name: "1 new from the agent" })).toBeVisible();
  thread().element().scrollIntoView({ block: "center" });
  await expect
    .element(page.getByRole("button", { name: /new from the agent/ }))
    .not.toBeInTheDocument();
});

function hide(hidden: boolean) {
  Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  Reflect.deleteProperty(document, "hidden");
  vi.unstubAllGlobals();
});

test("in a background tab the title carries the unread count and a native notification jumps back", async () => {
  const made: {
    title: string;
    options: NotificationOptions | undefined;
    onclick: (() => void) | null;
  }[] = [];
  class FakeNotification {
    static permission = "granted";
    onclick: (() => void) | null = null;
    constructor(title: string, options?: NotificationOptions) {
      made.push({ title, options, onclick: null });
      const entry = made.at(-1);
      Object.defineProperty(this, "onclick", {
        set: (fn: () => void) => {
          if (entry) entry.onclick = fn;
        },
        get: () => entry?.onclick ?? null,
      });
    }
    close() {}
  }
  vi.stubGlobal("Notification", FakeNotification);
  saveSet("prefs", new Set(["notify"]));
  const { server } = await awayFromThread();
  const title = "feature · v1 · follow-me";
  expect(document.title).toBe(title);

  hide(true);
  server.push(agentReply);
  await expect.poll(() => document.title).toBe(`(1) ${title}`);
  expect(made).toHaveLength(1);
  expect(made[0]?.title).toBe("Agent replied on src/lib.js:4");

  hide(false);
  await expect.poll(() => document.title).toBe(title);
  made[0]?.onclick?.();
  await expect.poll(inView).toBe(true);
});

test("permission is asked only when the reviewer turns the switch on", async () => {
  const asked = vi.fn(async () => "granted");
  vi.stubGlobal(
    "Notification",
    Object.assign(class {}, { permission: "default", requestPermission: asked }),
  );
  await awayFromThread();
  expect(asked).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Page options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Notify me of replies" }).click();
  await expect.poll(() => asked.mock.calls.length).toBe(1);
});

test("a toast goes after its time, but not while the pointer is on it", async () => {
  const gone = vi.fn();
  await render(
    <Toast
      title="Agent replied"
      preview="Because"
      ms={1000}
      action="View"
      onAction={() => {}}
      onDismiss={gone}
    />,
  );
  // Long enough that a slow runner still hovers before the toast's own time is up.
  await userEvent.hover(page.getByRole("article", { name: "Notification" }));
  await new Promise((r) => setTimeout(r, 1500));
  expect(gone).not.toHaveBeenCalled();
  await userEvent.unhover(page.getByRole("article", { name: "Notification" }));
  await expect.poll(() => gone.mock.calls.length, { timeout: 4000 }).toBe(1);
});

test("a toast also stays while focus is in it, so a keyboard reader gets the same time", async () => {
  const gone = vi.fn();
  await render(
    <>
      <Toast title="Agent replied" ms={1000} action="View" onAction={() => {}} onDismiss={gone} />
      <button type="button">Elsewhere</button>
    </>,
  );
  page.getByRole("button", { name: "View" }).element().focus();
  await new Promise((r) => setTimeout(r, 1500));
  expect(gone).not.toHaveBeenCalled();
  // Focus moves on to something outside the toast, as Tab would take it.
  page.getByRole("button", { name: "Elsewhere" }).element().focus();
  await expect.poll(() => gone.mock.calls.length, { timeout: 4000 }).toBe(1);
});

function reply(id: string, commentId: string, body: string) {
  return {
    type: "reply" as const,
    commentId: JSON.parse(`"${commentId}"`),
    reply: aReply({ id: JSON.parse(`"${id}"`), body }),
  };
}

test("a third answer folds the toasts into one that opens the list; previews are plain text", async () => {
  const { server } = await awayFromThread();
  server.push(reply("r_c1", "c_aaaaaa", "Because **a** is read `first`."));
  const toasts = () => page.getByRole("article", { name: "Notification" });
  await expect.element(toasts().getByText("Because a is read first.")).toBeVisible();
  server.push(reply("r_c2", "c_aaaaaa", "Second."));
  await expect.poll(() => toasts().elements().length).toBe(2);
  server.push(reply("r_c3", "c_aaaaaa", "Third."));
  await expect.element(page.getByText("3 new from the agent", { exact: true })).toBeVisible();
  expect(toasts().elements()).toHaveLength(1);

  await toasts().getByRole("button", { name: "Show all" }).click();
  await expect.element(page.getByRole("menuitem", { name: /Mark all as read/ })).toBeVisible();
  await page.getByRole("menuitem", { name: /Mark all as read/ }).click();
  await expect
    .element(page.getByRole("button", { name: /new from the agent/ }))
    .not.toBeInTheDocument();
  await expect.poll(() => toasts().elements().length).toBe(0);
});

test("a new plan version makes no toast; its banner says it", async () => {
  const { server } = await awayFromThread();
  server.push({
    type: "version",
    version: JSON.parse("2"),
    hash: "h2",
    carried: [
      {
        comment: aComment(),
        unit: null,
        offsets: null,
        changed: true,
        path: JSON.parse('"src/lib.js"'),
        newLine: null,
      },
    ],
  });
  await expect.element(page.getByRole("button", { name: "1 new from the agent" })).toBeVisible();
  expect(page.getByRole("article", { name: "Notification" }).elements()).toHaveLength(0);
});

test("a write no one claimed fails into an error toast whose Retry runs it again", async () => {
  const { server } = await renderReview(aState({ comments: [aComment({ replies: [aReply()] })] }));
  let attempts = 0;
  server.on("POST", "/api/resolved", () => {
    attempts += 1;
    if (attempts === 1) throw new Error("boom");
    return { resolved: ["c_aaaaaa"] };
  });
  await page.getByRole("button", { name: "Resolve" }).click();
  const error = page.getByRole("alert");
  await expect.element(error.getByText("Couldn't save that")).toBeVisible();
  await expect.element(error.getByText("Boom. Nothing changed on the page.")).toBeVisible();
  await error.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => attempts).toBe(2);
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  // The header strip is only for a review that ended.
  expect(page.getByText("This review has ended").elements()).toHaveLength(0);
});

test("after the agent answered in a background tab, the page offers notifications once", async () => {
  const asked = vi.fn(async () => "granted");
  vi.stubGlobal(
    "Notification",
    Object.assign(class {}, { permission: "default", requestPermission: asked }),
  );
  const { server } = await awayFromThread();
  const offer = () =>
    page
      .getByRole("article", { name: "Notification" })
      .filter({ hasText: "Hear when the agent answers?" });
  server.push(agentReply);
  await expect.element(page.getByRole("button", { name: "1 new from the agent" })).toBeVisible();
  expect(offer().elements()).toHaveLength(0);

  hide(true);
  server.push({ ...agentReply, reply: aReply({ id: JSON.parse('"r_hidden"'), body: "Later." }) });
  await expect.element(page.getByRole("button", { name: "2 new from the agent" })).toBeVisible();
  hide(false);
  await expect.element(offer()).toBeVisible();
  expect(asked).not.toHaveBeenCalled();
  await offer().getByRole("button", { name: "Turn on" }).click();
  await expect.poll(() => asked.mock.calls.length).toBe(1);
  await expect.element(offer()).not.toBeInTheDocument();

  hide(true);
  server.push({ ...agentReply, reply: aReply({ id: JSON.parse('"r_again"'), body: "Again." }) });
  await expect.element(page.getByRole("button", { name: "3 new from the agent" })).toBeVisible();
  hide(false);
  await new Promise((r) => setTimeout(r, 200));
  expect(offer().elements()).toHaveLength(0);
});

test("a phone shows one toast at a time, folding a second answer into it", async () => {
  await page.viewport(390, 844);
  try {
    const { server } = await renderReview(aState({ comments: [aComment()] }));
    const toasts = () => page.getByRole("article", { name: "Notification" });
    server.push(agentReply);
    await expect.poll(() => toasts().elements().length).toBe(1);
    server.push({ ...agentReply, reply: aReply({ id: JSON.parse('"r_dddddd"'), body: "Too." }) });
    await expect.element(page.getByText("2 new from the agent", { exact: true })).toBeVisible();
    expect(toasts().elements()).toHaveLength(1);
  } finally {
    await page.viewport(1280, 900);
  }
});

test("opening the list of new answers puts their toasts away", async () => {
  const { server } = await awayFromThread();
  server.push(agentReply);
  const toast = page.getByRole("article", { name: "Notification" });
  await expect.element(toast).toBeVisible();
  await page.getByRole("button", { name: "1 new from the agent" }).click();
  await expect.element(page.getByRole("menuitem", { name: /Agent replied on/ })).toBeVisible();
  await expect.element(toast).not.toBeInTheDocument();
});
