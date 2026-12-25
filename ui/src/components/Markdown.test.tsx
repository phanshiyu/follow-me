import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../index.css";
import { aWideTable } from "../test/factories.ts";
import { Markdown } from "./Markdown.tsx";

const reply = [
  "Because **a** is read first. See [the docs](https://example.com) and `assertNumber`.",
  "",
  '<img src="x" onerror="window.hacked = true"> <b>raw</b> ![alt text](https://example.com/x.png)',
  "",
  "```mermaid",
  "flowchart LR",
  "  add --> assertNumber",
  "```",
  "",
  "[bad](javascript:alert(1))",
].join("\n");

test("markdown renders safely and a mermaid fence becomes a diagram that opens in a lightbox", async () => {
  const screen = await render(<Markdown text={reply} title="Why a first" />);
  await expect.element(screen.getByText("a", { exact: true })).toBeVisible();
  expect(screen.container.querySelector("strong")?.textContent).toBe("a");
  expect(screen.container.querySelector("code")?.textContent).toBe("assertNumber");
  expect(screen.container.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
  expect(screen.container.querySelector("img")).toBeNull();
  expect(screen.container.querySelector("b")).toBeNull();
  await expect.element(screen.getByText(/<b>raw<\/b>/)).toBeVisible();
  expect(screen.container.textContent).toContain("alt text");
  expect(screen.container.querySelector('a[href^="javascript"]')).toBeNull();
  expect(Reflect.get(window, "hacked")).toBeUndefined();

  const diagram = screen.getByRole("button", { name: "Enlarge Why a first" });
  await expect
    .poll(() => diagram.element().querySelector("svg"), { timeout: 45_000 })
    .not.toBeNull();
  await diagram.click();
  const dialog = page.getByRole("dialog", { name: "Why a first" });
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Actual size" })).toBeVisible();
  expect(dialog.element().querySelector("svg")).not.toBeNull();
}, 60_000);

/** Markdown in a column as narrow as a margin note. */
async function narrow(text: string) {
  return render(
    <div style={{ width: 280 }}>
      <Markdown text={text} />
    </div>,
  );
}

test("a wide table scrolls sideways in its own frame, so every column can be reached", async () => {
  const screen = await narrow(`Where each setting lives:\n\n${aWideTable()}`);
  const frame = screen.getByRole("region", { name: "Table" });
  await expect.element(frame).toBeVisible();
  const el = frame.element();
  expect(el.querySelector("table")).not.toBeNull();
  expect(getComputedStyle(el).overflowX).toBe("auto");
  expect(el.scrollWidth).toBeGreaterThan(el.clientWidth);
  expect(el.getBoundingClientRect().right).toBeLessThanOrEqual(
    screen.container.getBoundingClientRect().right + 0.5,
  );
  // The keyboard reaches it, and its last column comes into view once scrolled to the end.
  expect(el.tabIndex).toBe(0);
  el.scrollLeft = el.scrollWidth;
  const last = [...el.querySelectorAll("th")].at(-1);
  await expect
    .poll(() => (last?.getBoundingClientRect().right ?? 0) - el.getBoundingClientRect().right)
    .toBeLessThanOrEqual(1);
  // A sentence still wraps to the column rather than running on beside the table.
  const words = screen.getByText("Where each setting lives:").element();
  expect(words.getBoundingClientRect().width).toBeLessThanOrEqual(280);
});

test("a table or code that fits is no stop for the keyboard", async () => {
  const screen = await narrow("| a | b |\n| - | - |\n| 1 | 2 |\n\n```\nshort\n```");
  await expect.element(screen.getByText("short")).toBeVisible();
  expect(screen.container.querySelector("[tabindex]")).toBeNull();
  expect(screen.container.querySelector("[role=region]")).toBeNull();
});

test("a long code line scrolls in its block, which the keyboard can reach", async () => {
  const screen = await narrow(`\`\`\`ts\nconst sum = ${"assertNumber(a) + ".repeat(6)}b;\n\`\`\``);
  const code = screen.getByRole("region", { name: "Code" });
  await expect.element(code).toBeVisible();
  const el = code.element();
  expect(el.tagName).toBe("PRE");
  expect(el.scrollWidth).toBeGreaterThan(el.clientWidth);
  expect(el.tabIndex).toBe(0);
});

test("a long link in prose wraps rather than running out of a narrow column", async () => {
  const url = `https://example.com/${"segment/".repeat(12)}end`;
  const screen = await narrow(`See ${url} for more.`);
  const para = screen.getByText(/See https/).element();
  expect(para.scrollWidth).toBeLessThanOrEqual(para.clientWidth + 1);
});

/** How wide `n` ch is in an element's own font. */
function chs(el: Element, n: number): number {
  const probe = document.createElement("span");
  probe.style.display = "inline-block";
  probe.style.width = `${n}ch`;
  el.append(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
}

const rectOf = (el: Element) => el.getBoundingClientRect();

function cellWith(root: Element, text: string): HTMLElement {
  const cell = [...root.querySelectorAll<HTMLElement>("td")].find((td) =>
    td.textContent?.includes(text),
  );
  if (cell === undefined) throw new Error(`no cell with ${text}`);
  return cell;
}

/**
 * The page's own font, and fonts that set the same words wider and narrower. How many lines a cell
 * wraps to rests on the font, so the test holds to what does not: widths in the cell's own ch.
 */
const FONTS = [{}, { fontFamily: "serif", fontSize: "20px" }, { fontFamily: "monospace" }];

test("a table's prose keeps a reading width and its identifiers one line, scrolling instead", async () => {
  for (const font of FONTS) {
    const screen = await render(
      <div style={{ width: 280, ...font }}>
        <Markdown text={aWideTable()} />
      </div>,
    );
    const frame = page
      .elementLocator(screen.container)
      .getByRole("region", { name: "Table" })
      .element();
    expect(getComputedStyle(frame).overflowX).toBe("auto");
    expect(frame.scrollWidth).toBeGreaterThan(frame.clientWidth);
    for (const words of [
      "the scheduler and the retry loop",
      "the status bar and the conflict check",
      "Clamped to the server maximum before the first attempt",
    ]) {
      // 16ch of its own font, though the frame is too narrow for the table: it scrolls instead.
      const cell = cellWith(screen.container, words);
      const width = rectOf(cell).width;
      expect(width, `${words} in ${JSON.stringify(font)}`).toBeGreaterThanOrEqual(
        chs(cell, 16) - 0.5,
      );
      // The words wrap inside it rather than running past it.
      expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth + 1);
    }
    // An identifier is one word: it never breaks, and its cell is only as wide as it.
    const id = cellWith(screen.container, "lastSuccessfulSyncTimestamp");
    const code = id.querySelector("code");
    if (code === null) throw new Error("no code in the identifier's cell");
    expect(getComputedStyle(code).whiteSpace).toBe("nowrap");
    expect(code.getClientRects().length).toBe(1);
    expect(id.dataset["cell"]).toBeUndefined();
    const padding = Number.parseFloat(getComputedStyle(id).paddingRight);
    expect(rectOf(id).width).toBeLessThanOrEqual(rectOf(code).width + padding + 1);
    // A short word keeps its own width rather than the prose's.
    const short = cellWith(screen.container, "number");
    expect(short.dataset["cell"]).toBeUndefined();
    const shortWidth = rectOf(short).width;
    expect(shortWidth).toBeLessThan(chs(short, 16));
  }
});

/** How wide a length a frame computed is, against the frame's width, without touching the frame. */
function widthOf(frame: Element, length: string): number {
  const box = document.createElement("div");
  box.style.position = "absolute";
  box.style.visibility = "hidden";
  box.style.width = `${frame.getBoundingClientRect().width}px`;
  const probe = document.createElement("div");
  probe.style.width = length;
  box.append(probe);
  document.body.append(box);
  const width = probe.getBoundingClientRect().width;
  box.remove();
  return width;
}

/** Whether each edge of a frame fades: neither does where nothing more lies beyond it. */
function fadeOf(el: Element): { start: boolean; end: boolean } {
  const style = getComputedStyle(el);
  const fades = (edge: string) => widthOf(el, style.getPropertyValue(edge) || "0px") > 0.5;
  return { start: fades("--scroll-fade-s"), end: fades("--scroll-fade-e") };
}

test("a frame that scrolls fades the edge with more beyond it, and one that fits does not", async () => {
  const screen = await narrow(
    `${aWideTable()}\n\n\`\`\`ts\nconst sum = ${"assertNumber(a) + ".repeat(6)}b;\n\`\`\``,
  );
  for (const name of ["Table", "Code"]) {
    const el = screen.getByRole("region", { name }).element();
    await expect.poll(() => fadeOf(el)).toEqual({ start: false, end: true });
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    await expect.poll(() => fadeOf(el)).toEqual({ start: true, end: true });
    el.scrollLeft = el.scrollWidth;
    await expect.poll(() => fadeOf(el)).toEqual({ start: true, end: false });
  }
  const fits = await narrow("| a | b |\n| - | - |\n| 1 | 2 |\n\n```\nshort\n```");
  await expect.element(fits.getByText("short")).toBeVisible();
  for (const el of fits.container.querySelectorAll("[data-scroll], pre")) {
    expect(fadeOf(el)).toEqual({ start: false, end: false });
  }
});

test("a frame that scrolls keeps its whole focus ring while it fades", async () => {
  const screen = await narrow(aWideTable());
  const frame = screen.getByRole("region", { name: "Table" }).element();
  await expect.poll(() => fadeOf(frame).end).toBe(true);
  await userEvent.tab();
  expect(document.activeElement).toBe(frame);
  const style = getComputedStyle(frame);
  expect(style.outlineStyle).toBe("solid");
  // A mask would clip a ring drawn outside the frame, so while focused the ring sits inside it
  // and the mask keeps a band for it at each edge.
  expect(Number.parseFloat(style.outlineOffset)).toBeLessThanOrEqual(
    -Number.parseFloat(style.outlineWidth),
  );
});

test("a numbered list that resumes after a block carries on where it left off", async () => {
  const text = [
    "1. read",
    "2. ask",
    "",
    "```",
    "code",
    "```",
    "",
    "3. skip",
    "",
    '<ol start="9"><li>raw</li></ol>',
  ].join("\n");
  const screen = await render(<Markdown text={text} />);
  await expect.element(screen.getByText("skip")).toBeVisible();
  const lists = [...screen.container.querySelectorAll("ol")];
  expect(lists.map((list) => list.getAttribute("start"))).toEqual([null, "3"]);
});

test("a checklist keeps each item's state, and a right-aligned column its side", async () => {
  const text = ["- [x] read", "- [ ] tried", "", "| Words | Width |", "|---|--:|", "| ja | 9 |"];
  const screen = await render(<Markdown text={text.join("\n")} />);
  const items = [...screen.container.querySelectorAll("li")].map((li) => li.textContent?.trim());
  expect(items).toEqual(["☑ read", "☐ tried"]);
  const figure = screen.getByRole("cell", { name: "9" });
  await expect.element(figure).toBeVisible();
  expect(getComputedStyle(figure.element()).textAlign).toContain("right");
});
