import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { aState } from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";

const guards = () => page.getByRole("listbox", { name: "Rows of src/lib.js" }).nth(1);

async function pickRowFour() {
  const row = guards()
    .getByRole("option", { name: /^Added 4/ })
    .element();
  if (!(row instanceof HTMLElement)) throw new Error("a row is an element");
  row.focus();
  await userEvent.keyboard(" ");
}

test("a flag reaches the agent when saved, and Submit review only finishes the review", async () => {
  const { server } = await renderReview(aState());
  server.on("POST", "/api/comments", (call) => {
    const body = typeof call.body === "object" && call.body !== null ? call.body : {};
    server.push({
      type: "comment",
      comment: JSON.parse(
        JSON.stringify({ ...body, id: "c_bbbbbb", createdAt: "2026-10-21T10:00:00Z" }),
      ),
    });
    return { id: "c_bbbbbb" };
  });
  server.on("POST", "/api/submit", () => ({}));

  await pickRowFour();
  await userEvent.keyboard("f");
  await userEvent.keyboard("Guard both in one call");
  await page.getByRole("button", { name: "major" }).click();
  await expect.element(page.getByRole("button", { name: "Send flag" })).toBeVisible();
  await page.getByRole("button", { name: "Send flag" }).click();

  const thread = page.getByRole("article", { name: "Thread" });
  await expect.element(thread.getByText("major")).toBeVisible();
  await expect.element(page.getByText("Pending")).not.toBeInTheDocument();
  await expect.element(page.getByText(/pending/)).not.toBeInTheDocument();
  const posted = server.calls.find((c) => c.method === "POST");
  expect(posted?.body).toEqual({
    anchor: expect.objectContaining({ kind: "hunk", commit: 1 }),
    context: expect.objectContaining({ path: "src/lib.js" }),
    body: "Guard both in one call",
    severity: "major",
  });

  await page.getByRole("button", { name: "Submit review" }).click();
  await expect.element(page.getByText(/already has every flag and question/)).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Submit and hand off/ })
    .click();
  await expect.poll(() => location.pathname.endsWith("/report")).toBe(true);
  expect(server.calls.some((c) => c.method === "POST" && c.path === "/api/submit")).toBe(true);
  history.replaceState(null, "", "/");
});

test("a failed save keeps the text and says why; Escape twice then discards it", async () => {
  const { server } = await renderReview(aState());
  await pickRowFour();
  await userEvent.keyboard("a");
  await userEvent.keyboard("Why?");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  // The failure shows in the box, beside the kept words, not in the page header.
  const alert = page.getByRole("textbox", { name: "Ask about line 4" }).element().closest("div");
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Couldn't send: not found. Your text is kept.Retry");
  expect(alert?.parentElement?.querySelector('[role="alert"]')).not.toBeNull();
  expect(page.getByRole("banner").getByRole("alert").elements()).toHaveLength(0);
  await expect.element(page.getByRole("textbox", { name: "Ask about line 4" })).toHaveValue("Why?");
  expect(server.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  server.on("POST", "/api/comments", () => ({ id: "c_bbbbbb" }));
  // Retry sends the same words again; here the reviewer discards them instead.
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("Press Esc again to discard")).toBeVisible();
  await expect.element(page.getByRole("textbox", { name: "Ask about line 4" })).toHaveValue("Why?");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
  await expect
    .element(guards().getByRole("option", { name: /^Added 4/ }))
    .toHaveAttribute("aria-selected", "false");
});

test("when the server goes away the page says so, keeps the draft, and carries on once it answers", async () => {
  const { server } = await renderReview(aState());
  await pickRowFour();
  await userEvent.keyboard("a");
  await userEvent.keyboard("Why check a first?");

  server.setDown(true);
  server.drop();
  await expect.element(page.getByText(/Reconnecting/)).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "Ask about line 4" }))
    .toHaveValue("Why check a first?");

  server.setDown(false);
  await expect.element(page.getByText(/Reconnecting/)).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("textbox", { name: "Ask about line 4" }))
    .toHaveValue("Why check a first?");
  expect(page.getByText("This review has ended").elements()).toHaveLength(0);
});

test("words survive moving the pick elsewhere, and come back on the same lines", async () => {
  await renderReview(aState());
  await pickRowFour();
  await userEvent.keyboard("a");
  await userEvent.keyboard("Half a thought");
  // Picking another row moves the box at once, before the 300 ms save would run.
  const other = guards()
    .getByRole("option", { name: /^Added 5/ })
    .element();
  if (!(other instanceof HTMLElement)) throw new Error("a row is an element");
  other.focus();
  await userEvent.keyboard(" ");
  await expect
    .element(page.getByRole("textbox", { name: "Ask about line 4" }))
    .not.toBeInTheDocument();

  // The box follows the pick, so it opens again on line 4 with the words.
  await pickRowFour();
  await expect
    .element(page.getByRole("textbox", { name: "Ask about line 4" }))
    .toHaveValue("Half a thought");
});

test("the caret stays in the box: severity and kind change by click or Alt key while typing", async () => {
  await renderReview(aState());
  await pickRowFour();
  await userEvent.keyboard("a");
  const box = page.getByRole("textbox", { name: "Ask about line 4" });
  await userEvent.keyboard("Guard");
  await userEvent.keyboard("{Alt>}f{/Alt}");
  await expect
    .element(page.getByRole("button", { name: "Flag", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "major", exact: true }).click();
  await expect.element(box).toHaveFocus();
  await userEvent.keyboard(" both");
  await expect.element(box).toHaveValue("Guard both");
  await userEvent.keyboard("{Alt>}1{/Alt}");
  await expect
    .element(page.getByRole("button", { name: "blocker", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByText(/send · Esc cancel/)).toBeVisible();
});

test("the send button says it is sending without changing its width", async () => {
  let release: (value: unknown) => void = () => {};
  const { server } = await renderReview(aState());
  server.on("POST", "/api/comments", () => ({ id: "c_bbbbbb" }));
  const realFetch = globalThis.fetch;
  // Holds the comment's POST until the test lets it through.
  globalThis.fetch = async (input, init) => {
    if (init?.method === "POST" && String(input).endsWith("/api/comments")) {
      await new Promise((resolve) => {
        release = resolve;
      });
    }
    return realFetch(input, init);
  };
  await pickRowFour();
  await userEvent.keyboard("a");
  await userEvent.keyboard("Why?");
  const send = page.getByRole("button", { name: "Send question" });
  const width = send.element().getBoundingClientRect().width;
  await send.click();
  const sending = page.getByRole("button", { name: "Sending…" });
  await expect.element(sending).toBeDisabled();
  expect(sending.element().getBoundingClientRect().width).toBe(width);
  release(undefined);
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
  globalThis.fetch = realFetch;
});

test("Retry in the box sends the same words again once the server takes them", async () => {
  const { server } = await renderReview(aState());
  await pickRowFour();
  await userEvent.keyboard("a");
  await userEvent.keyboard("Why?");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
  server.on("POST", "/api/comments", () => ({ id: "c_bbbbbb" }));
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
  expect(server.calls.filter((c) => c.path === "/api/comments").map((c) => c.body)).toEqual([
    expect.objectContaining({ body: "Why?" }),
    expect.objectContaining({ body: "Why?" }),
  ]);
});
