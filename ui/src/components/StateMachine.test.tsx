import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { State, StateMap } from "../lib/wire.ts";
import { aCoverage, aGuardedState, anOffer, aReply, OFFER } from "../test/factories.ts";
import { indexEntry } from "../test/pages.ts";
import { renderReview } from "../test/render.tsx";

const DIAGRAM = [
  "stateDiagram-v2",
  "  [*] --> Idle",
  "  Idle --> Checking: add",
  "  Checking --> Done: number",
  "  Checking --> Rejected: string",
].join("\n");

const loc = (path: string, start: number, end = start) => ({ path, start, end });

/**
 * Idle is the import commit 1 adds, which ran. Checking is assertNumber(a), one branch of two,
 * and the guard commit 6 adds, which the run never saw. Rejected is assertNumber(b), never run.
 * Done is code the branch does not touch.
 */
const MAP: StateMap = JSON.parse(
  JSON.stringify({
    states: {
      Idle: [loc("src/lib.js", 1)],
      Checking: [loc("src/lib.js", 4), loc("src/guard.js", 1, 3)],
      Rejected: [loc("src/lib.js", 5)],
      Done: [loc("types/other.ts", 1, 2)],
    },
    transitions: [
      { from: "Idle", to: "Checking", event: "add", at: [loc("src/lib.js", 3)] },
      { from: "Checking", to: "Done", event: "number", at: [loc("src/lib.js", 4)] },
      { from: "Checking", to: "Rejected", event: "string", at: [loc("src/lib.js", 5)] },
    ],
  }),
);

/**
 * One run per test: two tests take add (line 3), one takes number (line 4), and none takes string
 * (line 5). No single test takes add and then number.
 */
const PER_TEST = {
  "adds two numbers": { lines: { "src/lib.js": [1, 3] } },
  "checks its input": { lines: { "src/lib.js": [3] } },
  "finishes a sum": { lines: { "src/lib.js": [4] } },
};

/** Commit 2 offered a state machine; the reviewer accepted and the agent answered with a map. */
function answered(map: StateMap = MAP, diagram = DIAGRAM): State {
  const base = aGuardedState();
  return aGuardedState({
    commits: base.commits.map((c) => (c.index === 1 ? { ...c, offers: [anOffer()] } : c)),
    comments: [
      JSON.parse(
        JSON.stringify({
          id: "c_offer1",
          anchor: { kind: "message", commit: 1 },
          context: { commitMessage: "Guard add", path: null },
          body: "Draw UploadButton as a state machine",
          createdAt: "2026-10-22T10:00:00Z",
          kind: "question",
          offer: OFFER,
          replies: [aReply({ body: "Here it is.", diagram, map })],
        }),
      ),
    ],
  });
}

type Machine = {
  readonly map?: StateMap;
  readonly diagram?: string;
  readonly tests?: Record<string, { lines: Record<string, number[]> }>;
};

async function withMachine(
  coverage: "aggregate" | "per-test" | "none" = "aggregate",
  { map = MAP, diagram = DIAGRAM, tests = PER_TEST }: Machine = {},
) {
  const rendered = await renderReview(answered(map, diagram), (server) => {
    if (coverage === "none") return;
    server.on("GET", "/api/coverage", () => aCoverage(coverage === "per-test" ? { tests } : {}));
  });
  await expect
    .poll(() => card().element().querySelector("[data-pick]"), { timeout: 45_000 })
    .not.toBeNull();
  return rendered;
}

const card = () =>
  page.getByRole("article", { name: "Offer: Draw UploadButton as a state machine" });
const diagram = () =>
  card()
    .getByRole("button", { name: /^Enlarge/ })
    .element().parentElement;
const state = (name: string) => card().getByRole("button", { name: new RegExp(`^${name}, `) });
const edge = (from: string, to: string) =>
  card().getByRole("button", { name: new RegExp(`^${from} → ${to}, `) });
const edgePath = (from: string, to: string) => {
  const pick = edge(from, to).element();
  return pick.previousElementSibling;
};
const table = () =>
  card().getByRole("table", { name: "States and moves of The agent's state machine" });
const rowOf = (name: string) => table().getByRole("row").filter({ hasText: name }).first();
const lib = (n: number) => page.getByRole("listbox", { name: "Rows of src/lib.js" }).nth(n - 1);
const back = () => page.getByRole("button", { name: "Back to commit 2" });

/** Puts the diagram in view, as a reader would be, and returns where the page stood. */
function readDiagram(): number {
  diagram()?.scrollIntoView({ block: "center" });
  return window.scrollY;
}

test("each mapped state carries its coverage as a badge and words", async () => {
  await withMachine();
  await expect.element(state("Idle")).toHaveAccessibleName("Idle, covered, 1 of 1 line");
  await expect
    .element(state("Checking"))
    .toHaveAccessibleName("Checking, partly covered, 1 of 1 line");
  await expect
    .element(state("Rejected"))
    .toHaveAccessibleName("Rejected, not covered, 0 of 1 line");
  await expect.element(state("Done")).toHaveAccessibleName("Done, coverage unknown");

  const badge = (name: string) => state(name).element().querySelector("text.sm-added")?.textContent;
  expect([badge("Idle"), badge("Rejected"), badge("Done")]).toEqual(["✓", "✕", undefined]);
  expect(state("Checking").element().querySelector("path.sm-added")).not.toBeNull();
  expect(state("Idle").element().querySelector("title")?.textContent).toBe(
    "Idle: covered, 1 of 1 line",
  );

  await expect
    .element(card().getByText(/^from tests at/))
    .toHaveTextContent("from tests at b164dd3");
  expect(rowOf("Rejected").element().textContent).toContain("✕not covered0/1");
  expect(rowOf("Idle → Checking").element().textContent).toContain("✓covered1/1");
  expect(rowOf("Done").element().textContent).toContain("outside this branchunknown");
}, 60_000);

test("without a test run every state is plain and the legend says so", async () => {
  await withMachine("none");
  await expect.element(state("Idle")).toHaveAccessibleName("Idle, coverage unknown");
  expect(card().element().querySelector("text.sm-added")).toBeNull();
  await expect.element(card().getByText(/no test run yet/)).toBeVisible();
  expect(card().getByRole("button", { name: "Ask the agent" }).query()).toBeNull();
}, 60_000);

test("clicking a state jumps to its code, and Back returns to the diagram", async () => {
  await withMachine();
  const before = readDiagram();
  await state("Idle").click();
  const target = lib(1).getByRole("option", { name: /^Added 1: import/ });
  await expect.element(target).toBeInViewport();
  await expect.element(target).toHaveClass(/row-flash/);
  await expect.element(indexEntry(/^1 /)).toHaveAttribute("aria-current", "location");
  await back().click();
  await expect.poll(() => window.scrollY).toBe(before);
  await expect.element(back()).not.toBeInTheDocument();

  state("Rejected").element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(lib(2).getByRole("option", { name: /^Added 5: / })).toHaveClass(/row-flash/);
  await expect.element(back()).toBeVisible();
}, 60_000);

test("a state in several places lists them, and one outside the branch peeks", async () => {
  await withMachine();
  readDiagram();
  await state("Checking").click();
  const list = page.getByRole("dialog", { name: "Places of Checking" });
  await expect.element(list).toBeVisible();
  expect(list.element().textContent).toContain("2 places of Checking");
  await list.getByRole("button", { name: /^src\/guard\.js:1 in commit 6/ }).click();
  const guard = page
    .getByRole("listbox", { name: "Rows of src/guard.js" })
    .getByRole("option", { name: /^Added 1: export function assertNumber/ });
  await expect.element(guard).toBeInViewport();
  await expect.element(back()).toBeVisible();

  await back().click();
  await state("Done").click();
  const peek = page.getByRole("dialog", { name: "State of Done at types/other.ts:1" });
  await expect.element(peek.getByText("outside this branch")).toBeVisible();
  await expect.element(peek.getByText(/This branch does not change these lines/)).toBeVisible();
  await expect.element(back()).not.toBeInTheDocument();
}, 60_000);

test("the table links every state and move to its code", async () => {
  await withMachine();
  readDiagram();
  await rowOf("Idle → Checking").getByRole("button", { name: "src/lib.js:3 in commit 1" }).click();
  await expect
    .element(lib(1).getByRole("option", { name: /^Context 3: export function add/ }))
    .toBeInViewport();
  await expect.element(back()).toBeVisible();
  await back().click();

  await rowOf("Checking").getByRole("button", { name: "Checking" }).click();
  await expect.element(page.getByRole("dialog", { name: "Places of Checking" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await rowOf("Checking")
    .getByRole("button", { name: /^src\/guard\.js:1-3 in commit 6/ })
    .click();
  await expect
    .element(
      page.getByRole("listbox", { name: "Rows of src/guard.js" }).getByRole("option").first(),
    )
    .toBeInViewport();
}, 60_000);

test("labels long enough to wrap keep their state's mark and their own moves", async () => {
  const lines = [
    "stateDiagram-v2",
    '  state "Waiting for the agent to reply to the question" as W',
    "  W --> Done: the request times out after 30 seconds",
    "  W --> Done: the request is cancelled by the reader",
  ];
  const move = (event: string, line: number) => ({
    from: "Waiting for the agent to reply to the question",
    to: "Done",
    event,
    at: [loc("src/lib.js", line)],
  });
  // The map lists the moves in the other order from the diagram.
  const map: StateMap = JSON.parse(
    JSON.stringify({
      states: {
        "Waiting for the agent to reply to the question": [loc("src/lib.js", 1)],
        Done: [loc("src/lib.js", 3)],
      },
      transitions: [
        move("the request is cancelled by the reader", 5),
        move("the request times out after 30 seconds", 3),
      ],
    }),
  );
  await withMachine("per-test", { map, diagram: lines.join("\n") });
  await expect.element(state("Waiting for the agent to reply to the question")).toBeInTheDocument();
  const pickOf = (words: string) =>
    [...card().element().querySelectorAll("g.edgeLabel")]
      .find((label) => label.textContent?.replace(/\s/g, "").includes(words))
      ?.getAttribute("data-pick");
  expect(pickOf("cancelledbythereader")).toBe("edge:0");
  expect(pickOf("timesoutafter30seconds")).toBe("edge:1");
}, 60_000);

test("the lightbox keeps the marks, and a state clicked there jumps from the page", async () => {
  await withMachine();
  const before = readDiagram();
  await card().getByRole("button", { name: "Enlarge The agent's state machine" }).click();
  const box = page.getByRole("dialog", { name: "The agent's state machine" });
  const inBox = (name: string) => box.getByRole("button", { name: new RegExp(`^${name}, `) });
  await expect
    .element(inBox("Rejected"))
    .toHaveAccessibleName("Rejected, not covered, 0 of 1 line");
  expect(
    inBox("Rejected")
      .element()
      .querySelector(":scope > rect, :scope > path")
      ?.getAttribute("style"),
  ).toContain("stroke-dasharray: 2 3");

  await inBox("Idle").click();
  await expect.element(box).not.toBeInTheDocument();
  await expect.element(lib(1).getByRole("option", { name: /^Added 1: import/ })).toBeInViewport();
  await back().click();
  await expect.poll(() => window.scrollY).toBe(before);
}, 60_000);

test("hiding coverage takes the marks off the diagram", async () => {
  await withMachine();
  await userEvent.keyboard("g");
  await expect.element(state("Idle")).toHaveAccessibleName("Idle, coverage unknown");
  expect(card().element().querySelector("text.sm-added")).toBeNull();
  await expect.element(edge("Checking", "Rejected")).toHaveAccessibleName(/coverage unknown$/);
  expect(edgePath("Checking", "Rejected")?.getAttribute("style")).not.toContain("--cov-");
}, 60_000);

const badgeOf = (from: string, to: string) =>
  edge(from, to).element().querySelector("text.sm-added")?.textContent;

test("with one run per test, each edge is green with its test count or red and dashed", async () => {
  await withMachine("per-test");
  await expect
    .element(edge("Idle", "Checking"))
    .toHaveAccessibleName("Idle → Checking, taken by 2 tests");
  await expect
    .element(edge("Checking", "Done"))
    .toHaveAccessibleName("Checking → Done, taken by 1 test");
  await expect
    .element(edge("Checking", "Rejected"))
    .toHaveAccessibleName("Checking → Rejected, no test takes it");
  expect([
    badgeOf("Idle", "Checking"),
    badgeOf("Checking", "Done"),
    badgeOf("Checking", "Rejected"),
  ]).toEqual(["2", "1", "✕"]);
  const style = (from: string, to: string) => edgePath(from, to)?.getAttribute("style") ?? "";
  expect(style("Idle", "Checking")).toContain("stroke: var(--cov-covered)");
  expect(style("Checking", "Rejected")).toContain("stroke: var(--cov-uncovered)");
  expect(style("Checking", "Rejected")).toContain("stroke-dasharray: 6 4");
  expect(edge("Idle", "Checking").element().querySelector("title")?.textContent).toBe(
    "Idle → Checking: taken by 2 tests\nTaken by: adds two numbers, checks its input",
  );

  // The table puts the untested move first and names the tests of each.
  const moves = table()
    .getByRole("row")
    .elements()
    .map((r): [string, string] => [
      r.querySelector("button")?.textContent ?? "",
      r.textContent ?? "",
    ])
    .filter(([name]) => name.includes("→"));
  expect(moves.map(([name]) => name)).toEqual([
    "Checking → Rejected",
    "Idle → Checking",
    "Checking → Done",
  ]);
  expect(moves[0]?.[1]).toContain("✕not covered0/1no test");
  expect(moves[1]?.[1]).toContain("adds two numberschecks its input");
  expect(moves[2]?.[1]).toContain("finishes a sum");
}, 60_000);

test("clicking or pressing Enter on an edge jumps to the line that performs it", async () => {
  await withMachine("per-test");
  const before = readDiagram();
  const badge = edge("Checking", "Rejected").element().querySelector("[data-edge-badge]");
  if (badge === null) throw new Error("no badge on the edge");
  await userEvent.click(badge);
  await expect.element(lib(2).getByRole("option", { name: /^Added 5: / })).toHaveClass(/row-flash/);
  await back().click();
  await expect.poll(() => window.scrollY).toBe(before);

  edge("Idle", "Checking").element().focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(lib(1).getByRole("option", { name: /^Context 3: export function add/ }))
    .toBeInViewport();
  await expect.element(back()).toBeVisible();
}, 60_000);

test("an aggregate run marks edges from their lines, without test names", async () => {
  await withMachine();
  await expect.element(edge("Idle", "Checking")).toHaveAccessibleName("Idle → Checking, covered");
  await expect
    .element(edge("Checking", "Rejected"))
    .toHaveAccessibleName("Checking → Rejected, not covered");
  expect([badgeOf("Idle", "Checking"), badgeOf("Checking", "Rejected")]).toEqual(["✓", "✕"]);
  await expect.element(notDriven()).not.toBeInTheDocument();
}, 60_000);

const commitMenu = () => page.getByRole("button", { name: "More on commit 2" });
const perTestItem = () => page.getByRole("menuitem", { name: "Ask for per-test coverage" });

test("after an aggregate run the commit's menu asks for per-test coverage, once", async () => {
  const { server } = await withMachine();
  server.on("POST", "/api/comments", () => ({ id: "c_ask001" }));
  await commitMenu().click();
  await perTestItem().click();
  await expect
    .poll(() => server.calls.find((c) => c.method === "POST" && c.path === "/api/comments")?.body)
    .toEqual({
      anchor: { kind: "message", commit: 1 },
      context: { commitMessage: "Guard add\n\nadd now rejects strings.", path: null },
      body: "Paths and sequences need one coverage run per test. Please run the tests one at a time with coverage and pass each run with `follow-me coverage <lcov> --test <id>`.",
      kind: "question",
    });
}, 60_000);

test("with per-test runs there is nothing to ask", async () => {
  await withMachine("per-test");
  await expect.element(notDriven()).toBeVisible();
  await commitMenu().click();
  await expect.element(page.getByRole("menuitem", { name: "Draw this commit" })).toBeVisible();
  expect(perTestItem().query()).toBeNull();
}, 60_000);

const notDriven = () => card().getByRole("region", { name: /^Not driven by any one test/ });
const outlinedEdges = () => diagram()?.querySelectorAll(".sm-sequence").length;

test("a sequence each step of which has a test, but no one test takes whole, is listed", async () => {
  await withMachine("per-test");
  await expect.element(notDriven()).toHaveAccessibleName("Not driven by any one test · 1");
  const row = notDriven().getByRole("listitem");
  // Idle → Checking → Rejected has an untested step, which its red edge already shows.
  await expect.element(row).toHaveAccessibleName("Idle → Checking → Done");
  expect(row.element().textContent).toContain("each step tested, never in one test");

  const show = row.getByRole("button", { name: "Show Idle → Checking → Done" });
  expect(outlinedEdges()).toBe(0);
  await show.hover();
  await expect.poll(outlinedEdges).toBe(2);
  await row.getByRole("button", { name: /^Flag / }).hover();
  await expect.poll(outlinedEdges).toBe(0);
  await show.click();
  await expect.element(show).toHaveAttribute("aria-pressed", "true");
  await row.getByRole("button", { name: /^Flag / }).hover();
  await expect.poll(outlinedEdges).toBe(2);
  await show.click();
  await expect.element(show).toHaveAttribute("aria-pressed", "false");
}, 60_000);

test("a sequence that only splices a tested self-loop into a listed one is not listed", async () => {
  // Checking retries on line 6, which only "retries" runs. Idle → Checking → Checking → Done is
  // driven by no one test either, but it is the listed gap with the loop spliced in.
  const map: StateMap = JSON.parse(
    JSON.stringify({
      ...MAP,
      transitions: [
        ...(MAP.transitions ?? []),
        { from: "Checking", to: "Checking", event: "retry", at: [loc("src/lib.js", 6)] },
      ],
    }),
  );
  await withMachine("per-test", {
    map,
    diagram: `${DIAGRAM}\n  Checking --> Checking: retry`,
    tests: { ...PER_TEST, retries: { lines: { "src/lib.js": [6] } } },
  });
  await expect.element(edge("Checking", "Checking")).toHaveAccessibleName(/taken by 1 test/);
  await expect.element(notDriven()).toHaveAccessibleName("Not driven by any one test · 1");
  await expect
    .element(notDriven().getByRole("listitem"))
    .toHaveAccessibleName("Idle → Checking → Done");
}, 60_000);

test("Flag as missing test posts a flag on the commit with the sequence as its body", async () => {
  const { server } = await withMachine("per-test");
  server.on("POST", "/api/comments", () => ({ id: "c_flag01" }));
  await notDriven()
    .getByRole("button", { name: "Flag Idle → Checking → Done as missing test" })
    .click();
  const box = notDriven().getByRole("textbox", { name: "Flag Idle → Checking → Done" });
  await expect.element(box).toHaveFocus();
  await expect
    .element(box)
    .toHaveValue(
      "Missing test: no single test drives Idle → Checking → Done; each step has its own test.",
    );
  await userEvent.keyboard(" Add one that sums.");
  await notDriven().getByRole("button", { name: "Send flag" }).click();
  await expect
    .poll(() => server.calls.find((c) => c.method === "POST" && c.path === "/api/comments")?.body)
    .toEqual({
      anchor: { kind: "message", commit: 1 },
      context: { commitMessage: "Guard add\n\nadd now rejects strings.", path: null },
      body: "Missing test: no single test drives Idle → Checking → Done; each step has its own test. Add one that sums.",
    });
  await expect.element(box).not.toBeInTheDocument();
}, 60_000);
