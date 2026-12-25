import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { countRenders } from "../test/devtools.ts";
import { aComment, aHunk, aLongState, aLongTalk, aReply, aState, HUNK } from "../test/factories.ts";
import { goToCommit } from "../test/pages.ts";
import { renderReview } from "../test/render.tsx";
import { Ticked } from "./Thread.tsx";

const thread = () => page.getByRole("article", { name: "Question thread" });
const bell = () => page.getByRole("button", { name: /new from the agent/ });

function agentReply(body: string, id = "r_cccccc") {
  return {
    type: "reply" as const,
    commentId: JSON.parse('"c_aaaaaa"'),
    reply: aReply({ id: JSON.parse(`"${id}"`), body, createdAt: new Date().toISOString() }),
  };
}

test("each turn says who spoke and when, with the exact time on hover", async () => {
  await renderReview(aState({ comments: [aComment({ replies: [aReply()] })] }));
  const card = thread();
  // The thread opens on who asked and when, above the conversation.
  expect(card.element().textContent).toMatch(/^You·?asked/);
  const times = [...card.element().querySelectorAll("time")];
  expect(times.map((t) => t.dateTime)).toEqual([
    "2026-10-21T10:00:00.000Z",
    "2026-10-21T10:01:00.000Z",
  ]);
  expect(times[0]?.title).toMatch(/2026/);
  const agent = card.element().querySelector('[data-turn="agent"]');
  expect(agent?.textContent).toContain("Agent");
});

test("a new agent reply is marked New until it has been on screen", async () => {
  const { server } = await renderReview(aLongState({ comments: [aComment()] }));
  await goToCommit(/^8 · Step 8/);
  server.push(agentReply("Because a is read first."));
  await expect.element(thread().getByText("New", { exact: true })).toBeInTheDocument();
  await expect.element(bell()).toBeVisible();

  thread().element().scrollIntoView({ block: "center" });
  await expect.element(thread().getByText("New", { exact: true })).not.toBeInTheDocument();
  await expect.element(bell()).not.toBeInTheDocument();
});

test("a reply taller than the screen counts as read once it fills half of it", async () => {
  const { server } = await renderReview(aLongState({ comments: [aComment()] }));
  await goToCommit(/^8 · Step 8/);
  const long = Array.from({ length: 120 }, (_, i) => `Line ${i + 1} of a long answer.`).join(
    "\n\n",
  );
  server.push(agentReply(long));
  await expect.element(bell()).toBeVisible();

  const turn = () => thread().element().querySelector('[data-turn="agent"]');
  await expect.poll(() => turn()?.getBoundingClientRect().height ?? 0).toBeGreaterThan(1800);
  // A commit off screen is not laid out until it comes near. There the commit grows to hold the
  // reply a moment later; read it once it has, or the page would grow under the reader.
  turn()?.scrollIntoView({ block: "center" });
  await expect
    .poll(() => {
      const note = turn()?.closest("[data-note]");
      const block = note?.closest("[data-manuscript]");
      if (note === null || note === undefined || block === null || block === undefined) return true;
      return block.getBoundingClientRect().bottom >= note.getBoundingClientRect().bottom - 1;
    })
    .toBe(true);
  turn()?.scrollIntoView({ block: "center" });
  await expect.element(bell()).not.toBeInTheDocument();
});

test("a carried thread shows what the new plan answered after its replies, with the status", async () => {
  const state = aState({
    version: JSON.parse("3"),
    previous: {
      version: JSON.parse("2"),
      comments: [],
      responses: [
        { comment: JSON.parse('"c_aaaaaa"'), status: "deferred", note: "In a follow-up branch." },
      ],
    },
    carried: [
      {
        comment: aComment({ kind: undefined, replies: [aReply({ body: "First thoughts." })] }),
        unit: JSON.parse(JSON.stringify(HUNK)),
        offsets: [3],
        changed: false,
        path: JSON.parse('"src/lib.js"'),
        newLine: 4,
      },
    ],
    units: [aHunk()],
  });
  await renderReview(state);
  const card = page.getByRole("article", { name: "Thread" });
  await expect.element(card.getByText("in v3 · Deferred")).toBeVisible();
  const text = card.element().textContent ?? "";
  expect(text.indexOf("First thoughts.")).toBeLessThan(text.indexOf("In a follow-up branch."));
});

const waitingLine = () => thread().getByRole("status");

test("an open question waits for the agent and says whether it is listening", async () => {
  const fresh = aComment({ createdAt: new Date().toISOString() });
  const { server } = await renderReview(aState({ comments: [fresh] }));
  expect(server.streams.at(-1)).toContain("presence=1");
  // A server that says nothing about the agent: plain waiting at first.
  await expect.element(waitingLine()).toHaveTextContent("Waiting for the agent");

  // A listening agent is named in the header; the line goes on waiting for its answer.
  server.presence(true);
  await expect.element(page.getByRole("banner").getByText("listening")).toBeVisible();
  await expect.element(waitingLine()).toHaveAttribute("data-waiting", "listening");

  server.presence(false);
  await expect.element(waitingLine()).toHaveAttribute("data-waiting", "away");

  server.push({
    type: "reply",
    commentId: JSON.parse('"c_aaaaaa"'),
    reply: aReply({ id: JSON.parse('"r_dddddd"') }),
  });
  await expect.element(waitingLine()).not.toBeInTheDocument();
});

const cardHeight = (name: string): number =>
  page.getByRole("article", { name, exact: true }).element().getBoundingClientRect().height;

test("a flag the agent was handed says so, until the agent replies, and nothing moves", async () => {
  const { kind: _asked, ...rest } = aComment();
  const flag = { ...rest, severity: "minor" as const };
  const card = page.getByRole("article", { name: "Thread", exact: true });
  const { server } = await renderReview(aState({ comments: [flag] }));
  // A flag waits for nothing, so nothing is said until an agent has it.
  await expect.element(card.getByRole("button", { name: "Reply" })).toBeInTheDocument();
  await expect.element(card.getByRole("status")).not.toBeInTheDocument();
  const before = cardHeight("Thread");

  server.presence(true);
  const renders = countRenders();
  server.pickup([flag.id]);
  await expect.element(card.getByRole("status")).toHaveTextContent("Picked up");
  expect(cardHeight("Thread")).toBe(before);
  // Only the mark renders for it: not the card, nor anything of the page around it.
  expect([renders("PickedUp"), renders("ThreadCard"), renders("Hunk")]).toEqual([1, 0, 0]);

  // Nobody is listening any more, so the mark alone must not promise an answer.
  server.presence(false);
  await expect.element(card.getByRole("status")).toHaveTextContent("Picked up · agent away");
  expect(cardHeight("Thread")).toBe(before);

  server.push({
    type: "reply",
    commentId: flag.id,
    reply: aReply({ id: JSON.parse('"r_dddddd"') }),
  });
  server.pickup([]);
  await expect.element(card.getByRole("status")).not.toBeInTheDocument();
});

test("a picked up question keeps its waiting line, which says when nobody is listening", async () => {
  const fresh = aComment({ createdAt: new Date().toISOString() });
  const { server } = await renderReview(aState({ comments: [fresh] }));
  server.presence(true);
  await expect.element(thread().getByText("Waiting for the agent")).toBeInTheDocument();
  const before = cardHeight("Question thread");
  server.pickup([fresh.id]);
  await expect.element(thread().getByText("Picked up")).toBeInTheDocument();
  await expect.element(thread().getByText("Waiting for the agent")).toBeInTheDocument();
  expect(cardHeight("Question thread")).toBe(before);

  server.presence(false);
  await expect.element(thread().getByText("Picked up · agent away")).toBeInTheDocument();
  await expect.element(thread().getByText("Waiting for the agent")).not.toBeInTheDocument();

  // It gave up after a long quiet spell, so waiting will not bring it back.
  server.presence(false, true);
  await expect
    .element(thread().getByText(/stopped listening after a long quiet spell\. Ask it to/))
    .toBeInTheDocument();
});

test("without word from the server, a question unanswered for five minutes says when it is picked up", async () => {
  await renderReview(aState({ comments: [aComment()] }));
  await expect.element(waitingLine()).toHaveAttribute("data-waiting", "away");
});

test("a flag waits for nothing until the reviewer replies to the agent", async () => {
  const flag = aComment({ kind: undefined, replies: [aReply()] });
  const { server } = await renderReview(
    aState({ comments: [flag], agent: { listening: true, since: new Date().toISOString() } }),
  );
  const card = page.getByRole("article", { name: "Thread" });
  expect(card.getByRole("status").elements()).toHaveLength(0);
  server.push({
    type: "reply",
    commentId: JSON.parse('"c_aaaaaa"'),
    reply: aReply({ id: JSON.parse('"r_eeeeee"'), author: "reviewer", body: "Are you sure?" }),
  });
  await expect.element(card.getByText("Waiting for the agent")).toBeVisible();
});

test("the reviewer's words render as markdown, like the agent's", async () => {
  await renderReview(aState({ comments: [aComment({ body: "Keep `take()` **pure**." })] }));
  await expect.element(thread().getByText("pure", { exact: true })).toBeVisible();
  expect(thread().element().querySelector("strong")?.textContent).toBe("pure");
  expect(thread().element().querySelector("code")?.textContent).toBe("take()");
});

test("Resolve reaches the server, folds the thread with its reply count, and Reopen undoes it", async () => {
  const { server } = await renderReview(aState({ comments: [aComment({ replies: [aReply()] })] }));
  server.on("POST", "/api/resolved", (call) => {
    const body = typeof call.body === "object" && call.body !== null ? call.body : {};
    const resolved = "resolved" in body && body.resolved === true;
    server.push({ type: "resolved", commentId: JSON.parse('"c_aaaaaa"'), resolved });
    return { resolved: resolved ? ["c_aaaaaa"] : [] };
  });
  await thread().getByRole("button", { name: "Resolve" }).click();
  expect(server.calls.find((c) => c.path === "/api/resolved")?.body).toEqual({
    comment: "c_aaaaaa",
    resolved: true,
  });
  const folded = page.getByRole("article", { name: "Resolved thread" });
  await expect
    .poll(() => folded.element().textContent)
    .toBe("Resolved — Why check a before b? · 1 replyReopen");

  await folded.getByRole("button", { name: "Reopen" }).click();
  await expect.element(thread()).toBeVisible();
  expect(server.calls.filter((c) => c.path === "/api/resolved").at(-1)?.body).toEqual({
    comment: "c_aaaaaa",
    resolved: false,
  });
});

test("the reviewer edits their own words in place, and the thread says it was edited", async () => {
  const { server } = await renderReview(aState({ comments: [aComment()] }));
  server.on("PUT", "/api/comments/c_aaaaaa", (call) => {
    const body = typeof call.body === "object" && call.body !== null ? call.body : {};
    const comment = JSON.parse(JSON.stringify({ ...body, editedAt: new Date().toISOString() }));
    server.push({ type: "comment-updated", comment });
    return comment;
  });
  await thread().getByRole("button", { name: "Your comment" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const box = page.getByRole("textbox", { name: "Edit your question" });
  await expect.element(box).toHaveValue("Why check a before b?");
  await expect.element(box).toHaveFocus();
  await userEvent.keyboard(" Is that on purpose?");
  await page.getByRole("button", { name: "Save" }).click();

  const put = server.calls.find((c) => c.method === "PUT")?.body;
  expect(put).toEqual(
    expect.objectContaining({ id: "c_aaaaaa", body: "Why check a before b? Is that on purpose?" }),
  );
  expect(put).not.toHaveProperty("replies");
  await expect.element(thread().getByText("Is that on purpose?", { exact: false })).toBeVisible();
  await expect.element(thread().getByTitle(/^Edited /)).toHaveTextContent("edited");
});

test("deleting asks once, says the agent may have seen it, then removes the comment", async () => {
  const { server } = await renderReview(aState({ comments: [aComment({ kind: undefined })] }));
  server.on("DELETE", "/api/comments/c_aaaaaa", () => {
    server.push({ type: "comment-deleted", id: JSON.parse('"c_aaaaaa"') });
    return { deleted: "c_aaaaaa" };
  });
  const card = page.getByRole("article", { name: "Thread" });
  await card.getByRole("button", { name: "Your comment" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const confirm = card.getByRole("group", { name: "Delete this flag" });
  await expect.element(confirm.getByText("Your agent may already have seen it.")).toBeVisible();
  await expect.element(confirm.getByRole("button", { name: "Cancel" })).toHaveFocus();
  expect(server.calls.some((c) => c.method === "DELETE")).toBe(false);
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect.element(card).not.toBeInTheDocument();
});

test("words carried from an earlier version cannot be edited", async () => {
  const state = aState({
    version: JSON.parse("2"),
    previous: { version: JSON.parse("1"), comments: [], responses: [] },
    carried: [
      {
        comment: aComment({ kind: undefined }),
        unit: JSON.parse(JSON.stringify(HUNK)),
        offsets: [3],
        changed: false,
        path: JSON.parse('"src/lib.js"'),
        newLine: 4,
      },
    ],
  });
  await renderReview(state);
  const card = page.getByRole("article", { name: "Thread" });
  await expect.element(card).toBeVisible();
  expect(card.getByRole("button", { name: "Your comment" }).elements()).toHaveLength(0);
});

test("Esc leaves an unchanged edit at once; only new words ask before they go", async () => {
  await renderReview(aState({ comments: [aComment()] }));
  const edit = async () => {
    await thread().getByRole("button", { name: "Your comment" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await expect.element(page.getByRole("textbox")).toHaveFocus();
  };
  await edit();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();

  await edit();
  await userEvent.keyboard(" Really?");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("Press Esc again to discard")).toBeVisible();
  await expect.element(page.getByRole("textbox")).toHaveValue("Why check a before b? Really?");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
});

test("a thread that arrives while the page is open rises in; the ones it opened with do not", async () => {
  const { server } = await renderReview(
    aState({ comments: [aComment({ id: JSON.parse('"c_first1"') })] }),
  );
  const first = page.getByRole("article", { name: "Question thread" }).first();
  await expect.element(first).toBeVisible();
  await new Promise((r) => setTimeout(r, 1100));
  server.push({
    type: "comment",
    comment: aComment({
      id: JSON.parse('"c_later1"'),
      author: "agent",
      kind: undefined,
      body: "Read take() first.",
    }),
  });
  const later = page.getByRole("article", { name: "Thread" });
  await expect.element(later).toHaveClass(/rise-in/);
  expect(first.element().className).not.toMatch(/rise-in/);
});

test("short notes set their `code spans` as code and leave a lone backtick alone", async () => {
  const screen = await render(
    <p>
      <Ticked text="a caller with `cost` tokens, and a stray ` here" />
    </p>,
  );
  expect(screen.container.querySelector("code")?.textContent).toBe("cost");
  expect(screen.container.textContent).toBe("a caller with cost tokens, and a stray ` here");
});

const conversation = () => thread().getByRole("region", { name: "Conversation" });

/** How far the conversation is from resting on its newest words. */
const fromBottom = (el: Element) => el.scrollHeight - el.scrollTop - el.clientHeight;

/** Scrolls the conversation as a reader would and waits for it to hear about it. */
async function scrollTo(el: Element, top: number): Promise<void> {
  await new Promise((done) => {
    el.addEventListener("scroll", done, { once: true });
    el.scrollTop = top;
  });
}

test("a long conversation scrolls inside its thread, newest words in view, head and Reply outside", async () => {
  await renderReview(aState({ comments: [aComment({ replies: aLongTalk(10) })] }));
  await expect.element(conversation()).toBeVisible();
  const list = conversation().element();
  expect(list.clientHeight).toBeLessThanOrEqual(window.innerHeight * 0.6 + 1);
  expect(list.scrollHeight).toBeGreaterThan(list.clientHeight + 100);
  await expect.poll(() => fromBottom(list)).toBeLessThan(2);
  // More above, so the top edge fades.
  expect(list.parentElement?.querySelector("[data-fade=top]")).not.toBeNull();
  // The keyboard and a screen reader reach every turn through it.
  expect(list.tabIndex).toBe(0);
  expect(list.querySelectorAll("[data-turn]")).toHaveLength(10);
  const opening = thread().element().querySelector('[data-turn="reviewer"]');
  expect(opening).not.toBeNull();
  expect(list.contains(opening)).toBe(false);
  // Who asked and when, and the actions, stay put outside it.
  const asked = thread().element().querySelector('time[datetime="2026-10-21T10:00:00.000Z"]');
  expect(asked).not.toBeNull();
  expect(list.contains(asked)).toBe(false);
  const reply = thread().getByRole("button", { name: "Reply", exact: true }).element();
  expect(list.contains(reply)).toBe(false);
  // A wheel at either end goes on to the page.
  expect(getComputedStyle(list).overscrollBehaviorY).toBe("auto");
});

test("a short thread is not a scroll region and is no extra stop for the keyboard", async () => {
  await renderReview(aState({ comments: [aComment({ replies: [aReply()] })] }));
  await expect.element(thread().getByText(/is read first/)).toBeVisible();
  expect(thread().element().querySelector("[role=region]")).toBeNull();
  expect(thread().element().querySelector("[data-fade]")).toBeNull();
  expect(thread().element().querySelector('div[tabindex="0"]')).toBeNull();
});

test("the conversation follows a new reply, unless the reviewer scrolled up to read", async () => {
  const { server } = await renderReview(
    aState({ comments: [aComment({ replies: aLongTalk(10) })] }),
  );
  await expect.element(conversation()).toBeVisible();
  const list = conversation().element();
  await expect.poll(() => fromBottom(list)).toBeLessThan(2);

  server.push(agentReply("The newest answer, which the reader should not have to look for."));
  await expect.element(thread().getByText(/The newest answer/)).toBeInTheDocument();
  await expect.poll(() => fromBottom(list)).toBeLessThan(2);

  await scrollTo(list, 0);
  server.push(agentReply("One more answer that arrives while they read.", "r_dddddd"));
  await expect.element(thread().getByText(/One more answer/)).toBeInTheDocument();
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  expect(list.scrollTop).toBe(0);
  expect(list.parentElement?.querySelector("[data-fade=bottom]")).not.toBeNull();
});

test("a newest reply taller than the frame opens at its first line, not its last", async () => {
  const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of the answer.`).join(
    "\n\n",
  );
  const replies = [...aLongTalk(4), aReply({ id: JSON.parse('"r_longer"'), body: long })];
  await renderReview(aState({ comments: [aComment({ replies })] }));
  await expect.element(conversation()).toBeVisible();
  const list = conversation().element();
  const first = thread().getByText("Paragraph 1 of the answer.").element();
  await expect
    .poll(() => first.getBoundingClientRect().top - list.getBoundingClientRect().top)
    .toBeLessThan(80);
  expect(first.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    list.getBoundingClientRect().top,
  );
});
