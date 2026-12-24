import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { aComment, aGuardedState, aState } from "../test/factories.ts";
import { renderReview } from "../test/render.tsx";

const concern = (id: string, text: string) => ({
  id,
  unit: "h_7da8387be1bf",
  severity: "major",
  kind: "missing-test",
  text,
  lines: [2],
});

/** Commit 2 carries two agent concerns, and the reviewer flagged once and asked once. */
function reviewed() {
  const state = aGuardedState({
    comments: [
      aComment({ id: JSON.parse('"c_aaaaaa"'), kind: undefined, body: "Guard both at once" }),
      aComment({
        id: JSON.parse('"c_bbbbbb"'),
        body: "Why here?",
        anchor: { kind: "message", commit: 5 },
      }),
    ],
  });
  return {
    ...state,
    commits: state.commits.map((c) =>
      c.index === 1
        ? JSON.parse(
            JSON.stringify({
              ...c,
              concerns: [
                concern("k_00000001", "No test covers add('1', 2)."),
                concern("k_00000002", "mul is left unguarded."),
              ],
            }),
          )
        : c,
    ),
  };
}

const dialog = () => page.getByRole("dialog");

test("the dialog sums up the review and decides each concern on its own", async () => {
  const { server } = await renderReview(reviewed());
  server.on("POST", /^\/api\/concerns\//, () => ({}));
  await page.getByRole("banner").getByRole("button", { name: "Submit review" }).click();
  await expect.element(dialog().getByRole("button", { name: /^1 Flags/ })).toBeVisible();
  await expect.element(dialog().getByRole("button", { name: /^1 Questions/ })).toBeVisible();
  await expect.element(dialog().getByRole("button", { name: /^0 of 8 Read/ })).toBeVisible();
  // Two concerns are quick to decide one at a time.
  await expect.element(dialog().getByRole("button", { name: "Keep all" })).not.toBeInTheDocument();
  await expect.element(dialog().getByText("2 concerns to decide")).toBeVisible();

  await dialog().getByRole("button", { name: "Dismiss: mul is left unguarded." }).click();
  expect(server.calls.filter((c) => c.method === "POST").map((c) => [c.path, c.body])).toEqual([
    ["/api/concerns/k_00000002", { decision: "dismissed" }],
  ]);
});

test("a figure or a concern closes the dialog and goes to what it names", async () => {
  await renderReview(reviewed());
  await page.getByRole("banner").getByRole("button", { name: "Submit review" }).click();
  await dialog()
    .getByRole("button", { name: /^1 Questions/ })
    .click();
  await expect.element(dialog()).not.toBeInTheDocument();
  await expect.poll(() => document.activeElement?.closest("section")?.id ?? null).toBe("commit-6");

  await page.getByRole("banner").getByRole("button", { name: "Submit review" }).click();
  await dialog()
    .getByRole("button", { name: /^mul is left unguarded/ })
    .click();
  await expect.element(dialog()).not.toBeInTheDocument();
  await expect
    .poll(() => {
      const card = document.querySelector('[data-thread-id="k_00000002"]');
      const box = card?.getBoundingClientRect();
      return box !== undefined && box.top >= 0 && box.bottom <= window.innerHeight;
    })
    .toBe(true);
});

test("with nothing flagged the dialog says the branch looks good, and the shortcut submits", async () => {
  const { server } = await renderReview(aState());
  server.on("POST", "/api/submit", () => ({}));
  await userEvent.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");
  await expect
    .element(
      dialog().getByText("Nothing flagged. Submitting tells your agent the branch looks good."),
    )
    .toBeVisible();
  // A count of nothing is left out.
  await expect.element(dialog().getByText("Flags", { exact: true })).not.toBeInTheDocument();
  await userEvent.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");
  await expect.poll(() => location.pathname.endsWith("/report")).toBe(true);
  expect(server.calls.some((c) => c.method === "POST" && c.path === "/api/submit")).toBe(true);
  history.replaceState(null, "", "/");
});

test("on a short window the buttons stay in view and the body scrolls", async () => {
  await page.viewport(390, 420);
  try {
    await renderReview(reviewed());
    await userEvent.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");
    const submit = dialog().getByRole("button", { name: /^Submit review/ });
    await expect.element(submit).toBeVisible();
    await expect
      .poll(() => submit.element().getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(window.innerHeight);
  } finally {
    await page.viewport(1280, 900);
  }
});

test("the title page and the dialog count the same open threads, the branch's included", async () => {
  const state = aGuardedState({
    comments: [
      aComment({ id: JSON.parse('"c_aaaaaa"') }),
      aComment({ id: JSON.parse('"c_pppppp"'), anchor: { kind: "plan" } }),
    ],
  });
  await renderReview(state);
  await expect
    .element(page.getByRole("region", { name: "Branch" }).getByText(/· 2 open threads/))
    .toBeVisible();
  await page.getByRole("banner").getByRole("button", { name: "Submit review" }).click();
  await expect.element(dialog().getByRole("button", { name: /^2 Open threads/ })).toBeVisible();
});
