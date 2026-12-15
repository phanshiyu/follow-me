import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { aComment, aHunk, aLongState, aReply, aState, HUNK } from "../test/factories.ts";
import { goToCommit } from "../test/pages.ts";
import { renderReview } from "../test/render.tsx";

const thread = () => page.getByRole("article", { name: "Question thread" });
const bell = () => page.getByRole("button", { name: /new from the agent/ });

function agentReply(body: string) {
  return {
    type: "reply" as const,
    commentId: JSON.parse('"c_aaaaaa"'),
    reply: aReply({ id: JSON.parse('"r_cccccc"'), body, createdAt: new Date().toISOString() }),
  };
}

test("each turn says who spoke and when, with the exact time on hover", async () => {
  await renderReview(aState({ comments: [aComment({ replies: [aReply()] })] }));
  const card = thread();
  const opening = card.element().querySelector('[data-turn="reviewer"]');
  expect(opening?.textContent).toMatch(/^You·?asked/);
  const times = [...card.element().querySelectorAll("time")];
  expect(times.map((t) => t.dateTime)).toEqual([
    "2026-10-21T10:00:00.000Z",
    "2026-10-21T10:01:00.000Z",
  ]);
  expect(times[0]?.title).toMatch(/2026/);
  const agent = card.element().querySelector('[data-turn="agent"]');
  expect(agent?.textContent).toContain("Agent");
  // Violet is the agent's colour: its turn carries the violet line.
  expect(agent?.className).toContain("border-[var(--ref-violet)]");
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

  server.presence(true);
  await expect.element(waitingLine()).toHaveTextContent("Waiting for the agent· it's listening");

  server.presence(false);
  await expect
    .element(waitingLine())
    .toHaveTextContent("Your agent picks this up the next time it runs follow-me.");

  server.push({
    type: "reply",
    commentId: JSON.parse('"c_aaaaaa"'),
    reply: aReply({ id: JSON.parse('"r_dddddd"') }),
  });
  await expect.element(waitingLine()).not.toBeInTheDocument();
});

test("without word from the server, a question unanswered for five minutes says when it is picked up", async () => {
  await renderReview(aState({ comments: [aComment()] }));
  await expect
    .element(waitingLine())
    .toHaveTextContent("No reply yet. Your agent picks this up the next time it runs follow-me.");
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
  await expect.element(card.getByText("· it's listening")).toBeVisible();
});

test("the reviewer's words render as markdown, like the agent's", async () => {
  await renderReview(aState({ comments: [aComment({ body: "Keep `take()` **pure**." })] }));
  await expect.element(thread().getByText("pure", { exact: true })).toBeVisible();
  expect(thread().element().querySelector("strong")?.textContent).toBe("pure");
  expect(thread().element().querySelector("code")?.textContent).toBe("take()");
});
