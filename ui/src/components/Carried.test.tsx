import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { aComment, aCommit, aHunk, aReply, aState, HUNK } from "../test/factories.ts";
import { goToCommit } from "../test/pages.ts";
import { renderReview } from "../test/render.tsx";

/** Plan v3: eight commits so the page scrolls, the v2 flag on the guard rows, its code changed. */
function v3() {
  const base = aState();
  const [first, second] = base.commits;
  if (first === undefined || second === undefined) throw new Error("two commits");
  return aState({
    version: JSON.parse("3"),
    commits: [
      first,
      second,
      ...Array.from({ length: 6 }, (_, i) =>
        aCommit(i + 2, {
          message: `Step ${i + 3}`,
          refs: [{ unit: aHunk().id, select: { kind: "lines", changes: [i + 10] } }],
        }),
      ),
    ],
    previous: { version: JSON.parse("2"), comments: [], responses: [] },
    carried: [
      {
        comment: aComment({
          kind: undefined,
          body: "Guard both in one call",
          replies: [aReply({ body: "Done, both are checked in one call." })],
        }),
        unit: JSON.parse(JSON.stringify(HUNK)),
        offsets: null,
        changed: true,
        path: JSON.parse('"src/lib.js"'),
        newLine: 5,
      },
      {
        comment: aComment({
          id: JSON.parse('"c_gone00"'),
          kind: undefined,
          body: "Drop the helper",
        }),
        unit: null,
        offsets: null,
        changed: true,
        path: JSON.parse('"src/lib.js"'),
        newLine: null,
      },
    ],
  });
}

test("a new plan version shows its banner, keeps the commit in place and carries the thread live", async () => {
  const { server } = await renderReview(aState({ commits: v3().commits }));
  await goToCommit(/^6 · Step 6/);
  const top = () => document.getElementById("commit-6")?.getBoundingClientRect().top ?? 0;
  const before = top();

  server.on("GET", "/api/state", () => v3());
  server.push({
    type: "version",
    version: JSON.parse("3"),
    hash: "h3",
    carried: v3().carried ?? [],
  });

  await expect
    .element(page.getByText("Plan v3 arrived: 2 threads moved to changed code"))
    .toBeVisible();
  expect(Math.abs(top() - before)).toBeLessThan(2);

  await page.getByLabelText("New plan version").getByRole("button", { name: "Got it" }).click();
  await expect
    .element(page.getByRole("region", { name: "New plan version" }))
    .not.toBeInTheDocument();

  const changed = page.getByRole("article", { name: "Thread" }).first();
  await expect.element(changed.getByText("Code changed since you asked")).toBeVisible();
  await expect.element(changed.getByText("What you commented on, in v2")).toBeVisible();
  // The v2 quote is the first guard; the rows now at that place add the second.
  await expect
    .element(changed.getByRole("region", { name: "What changed" }))
    .toHaveTextContent("assertNumber(a);+ assertNumber(b);");
  await expect.element(changed.getByText("Done, both are checked in one call.")).toBeVisible();
  await expect.element(page.getByText("This code is gone in v3")).toBeVisible();

  server.on("POST", "/api/comments/c_aaaaaa/replies", () => ({ id: "r_bbbbbb" }));
  await changed.getByRole("button", { name: "Reply" }).click();
  await userEvent.keyboard("Thanks");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  await expect
    .poll(() => server.calls.find((c) => c.path === "/api/comments/c_aaaaaa/replies")?.body)
    .toEqual({ author: "reviewer", body: "Thanks" });

  server.push({
    type: "reply",
    commentId: JSON.parse('"c_aaaaaa"'),
    reply: aReply({ id: JSON.parse('"r_cccccc"'), body: "Merged into one assert." }),
  });
  await expect.element(changed.getByText("Merged into one assert.")).toBeVisible();
});

test("a new version keeps the commit in place even when one above it is drawn only after", async () => {
  const { server } = await renderReview(aState({ commits: v3().commits }));
  await goToCommit(/^7 · Step 7/);
  const top = () => document.getElementById("commit-7")?.getBoundingClientRect().top ?? 0;
  const before = top();
  // Commit 2 is far above and not drawn, so it keeps the height it last had, without what the new
  // version adds to it. The browser draws it in a frame of its own choosing.
  const late = document.querySelector<HTMLElement>("#commit-2 [data-manuscript]");
  if (late === null) throw new Error("commit 2");
  await expect
    .poll(() => late.querySelector("[data-code]")?.checkVisibility({ contentVisibilityAuto: true }))
    .toBe(false);
  const height = late.offsetHeight;
  const painted: number[] = [];
  const watch = new MutationObserver(() => {
    if (document.querySelector('[aria-label="New plan version"]') === null) return;
    watch.disconnect();
    // Draw it in the next frame, after the page has put the reader back, and read where the
    // reader is once the frame that draws it has been painted.
    const grown = new ResizeObserver(() => {
      if (late.offsetHeight === height) return;
      grown.disconnect();
      setTimeout(() => painted.push(top()));
    });
    grown.observe(late);
    requestAnimationFrame(() => {
      late.style.contentVisibility = "visible";
    });
  });
  watch.observe(document.body, { childList: true, subtree: true });

  const next = v3();
  const longer = next.commits.map((commit) =>
    commit.index === 1
      ? { ...commit, message: `Guard add\n\n${"One more reason for it.\n\n".repeat(6)}` }
      : commit,
  );
  server.on("GET", "/api/state", () => ({ ...next, commits: longer }));
  server.push({
    type: "version",
    version: JSON.parse("3"),
    hash: "h3",
    carried: next.carried ?? [],
  });
  await expect.poll(() => painted.length).toBe(1);
  expect(late.offsetHeight).toBeGreaterThan(height + 100);
  expect(Math.abs((painted[0] ?? 0) - before)).toBeLessThan(2);

  // Putting the notice away takes its room from above the reader, who stays put too. Pressed in
  // place: the test driver's own click scrolls the page to reach a control in the sticky header.
  const dismiss = page
    .getByLabelText("New plan version")
    .getByRole("button", { name: "Got it" })
    .element();
  if (!(dismiss instanceof HTMLElement)) throw new Error("Got it");
  dismiss.click();
  await expect
    .element(page.getByRole("region", { name: "New plan version" }))
    .not.toBeInTheDocument();
  await expect.poll(() => Math.abs(top() - before)).toBeLessThan(2);
});
