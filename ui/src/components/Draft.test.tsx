import { expect, test } from "vitest";
import { page } from "vitest/browser";
import type { State } from "../lib/wire.ts";
import { countRenders } from "../test/devtools.ts";
import { aBranch } from "../test/factories.ts";
import { renderReview, settle } from "../test/render.tsx";

const pill = () => page.getByRole("status", { name: "Working draft" });

/** A branch of a few hunks, its rows named as the server names them. */
function branch(count: number): State {
  const state = aBranch(count, 12);
  const rows = Object.fromEntries(
    state.units.map((unit) => [
      unit.id,
      unit.kind === "hunk" ? unit.body.map((_, i) => `a${i}`) : [],
    ]),
  );
  return { ...state, rows: JSON.parse(JSON.stringify(rows)) };
}

/** A save of one line of the first file, as the server's frame tells it. */
function edit(state: State, line: number, text: string, rev: number) {
  const [unit] = state.units;
  if (unit?.kind !== "hunk") throw new Error("a hunk");
  const id = `h_${String(rev).padStart(12, "f")}`;
  const body = unit.body.map((row, i) => (i === line ? { ...row, text: `${text}\n` } : row));
  const commits = state.commits.map(({ changes: _changes, ...commit }) => ({
    ...commit,
    refs: commit.refs.map((r) =>
      r.unit === unit.id
        ? { unit: id, select: { kind: "lines", changes: unit.body.map((_, i) => i) } }
        : r,
    ),
  }));
  return {
    state: "live",
    commits,
    files: [
      {
        path: unit.path,
        units: [{ ...unit, id, body, rows: unit.body.map((_, i) => `a${i}`), drafted: [line] }],
        refs: [],
        changed: 1,
      },
    ],
    names: [],
    more: 0,
    gone: [],
    rev,
    prevRev: rev - 1,
  };
}

test("a one-line save renders one hunk, and changes only its row", async () => {
  const state = branch(4);
  const { server } = await renderReview(state);
  const code = () => [...document.querySelectorAll("[data-rid]")];
  // Each hunk draws once more when its colouring arrives, which is not the save's doing.
  const coloured = () => document.querySelectorAll("[data-rid] .tok-keyword").length;
  await expect.poll(coloured).toBeGreaterThanOrEqual(state.units.length);
  await settle();
  const before = code();
  const renders = countRenders();
  const added: Node[] = [];
  const watch = new MutationObserver((records) => {
    for (const record of records) added.push(...record.addedNodes, ...record.removedNodes);
  });
  watch.observe(document.querySelector("main") ?? document.body, {
    childList: true,
    subtree: true,
  });

  server.draft(edit(state, 3, "export const saved = 1;", 1));
  await expect.element(page.getByText("export const saved = 1;")).toBeInTheDocument();
  await settle();
  watch.disconnect();

  expect(renders("Hunk")).toBe(1);
  // Every row is the element it was; only the edited one's words are new.
  expect(code().every((row, i) => row === before[i])).toBe(true);
  const elements = added.filter((node) => node instanceof Element);
  expect(elements.length).toBeLessThanOrEqual(40);
  await expect.element(pill()).toHaveTextContent("1 draft line");
});

test("a paused draft says why and keeps what it showed", async () => {
  const state = branch(2);
  const { server } = await renderReview(state);
  server.draft(edit(state, 3, "export const saved = 1;", 1));
  const paused = { state: "paused", reason: "another branch is checked out", commits: [] };
  const kept = edit(state, 3, "export const saved = 1;", 1).commits;
  server.draft({
    ...paused,
    commits: kept,
    files: [],
    names: [],
    more: 0,
    gone: [],
    rev: 2,
    prevRev: 1,
  });
  await expect.element(pill()).toHaveTextContent("draft paused");
  await expect.element(page.getByText("export const saved = 1;")).toBeVisible();
});

test("a missed frame reads the whole state again instead of showing half a save", async () => {
  const state = branch(2);
  const { server } = await renderReview(state);
  server.draft(edit(state, 3, "export const saved = 1;", 1));
  await expect.element(page.getByText("export const saved = 1;")).toBeVisible();
  const reads = () => server.calls.filter((c) => c.path === "/api/state").length;
  const before = reads();
  server.draft(edit(state, 4, "export const later = 2;", 7));
  await expect.poll(reads).toBe(before + 1);
});

test("an upgrade under an open tab asks it to reload", async () => {
  const state = { ...branch(2), app: "1.0.0" };
  const { server } = await renderReview(state);
  server.on("GET", "/api/state", () => ({ ...state, app: "1.1.0" }));
  server.setDown(true);
  server.drop();
  server.setDown(false);
  await expect.element(page.getByRole("button", { name: "Reload" })).toBeVisible();
});

/** A save of one line in every file of the branch, as a formatter's run leaves it. */
function everyFile(state: State, rev: number) {
  const one = edit(state, 3, "unused", rev);
  const units = state.units.flatMap((unit) => (unit.kind === "hunk" ? [unit] : []));
  const ids = units.map((_, i) => `h_${String(i).padStart(12, "e")}`);
  const files = units.map((unit, i) => ({
    path: unit.path,
    units: [
      {
        ...unit,
        id: ids[i],
        body: unit.body.map((row, k) =>
          k === 3 ? { ...row, text: `export const formatted_${i} = 1;\n` } : row,
        ),
        rows: unit.body.map((_, k) => `a${k}`),
        drafted: [3],
      },
    ],
    refs: [],
    changed: 1,
  }));
  const commits = state.commits.map(({ changes: _changes, ...commit }, i) => ({
    ...commit,
    refs: [{ unit: ids[i], select: { kind: "lines", changes: units[i]?.body.map((_, k) => k) } }],
  }));
  return { ...one, files, commits };
}

test("a save of many files draws those on screen first and the rest in later draws", async () => {
  const state = branch(40);
  const { server } = await renderReview(state);
  window.scrollTo(0, 0);
  const formatted = () => (document.querySelector("main")?.textContent ?? "").match(/formatted_/g);
  const draws: number[] = [];
  const watch = new MutationObserver(() => draws.push(formatted()?.length ?? 0));
  watch.observe(document.querySelector("main") ?? document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  server.draft(everyFile(state, 1));
  await expect.poll(() => formatted()?.length).toBe(40);
  watch.disconnect();
  const seen = draws.filter((n) => n > 0);
  // No single draw took them all, and the first had the file at the top of the page.
  expect(seen[0]).toBeLessThanOrEqual(8);
  expect(new Set(seen).size).toBeGreaterThan(3);
});
