import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../index.css";
import { placeholderHeight, renderDiagram, themeVariables } from "../lib/mermaid.ts";
import { Diagram } from "./Diagram.tsx";

const SOURCE = "flowchart LR\n  a[Request] --> b{take}\n  b --> c[Allowed]";

const drawing = (screen: { container: Element }) =>
  screen.container.querySelector<SVGSVGElement>("[data-diagram-frame] svg[id]");

async function drawn(source = SOURCE) {
  const screen = await render(<Diagram source={source} title="The bucket" />);
  await expect.poll(() => drawing(screen), { timeout: 45_000 }).not.toBeNull();
  return { screen, enlarge: screen.getByRole("button", { name: "Enlarge The bucket" }) };
}

/** A chain of boxes this long, which is far wider than any window. */
const chain = (n: number, way: "LR" | "TD") =>
  `flowchart ${way}\n${Array.from({ length: n }, (_, i) => `  n${i}[Step ${i}] --> n${i + 1}[Step ${i + 1}]`).join("\n")}`;

/** The size on screen of the drawing's smallest text, from its own font size and its scale. */
function smallestTextPx(svg: SVGSVGElement): number {
  const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
  const sizes = [...svg.querySelectorAll("g.node text")].map((label) =>
    Number.parseFloat(getComputedStyle(label).fontSize),
  );
  if (sizes.length === 0) throw new Error("the drawing has no labels");
  return Math.min(...sizes) * scale;
}

afterEach(async () => {
  await page.viewport(1280, 900);
});

test("the lightbox copies the diagram's source, and closes", async () => {
  const { enlarge } = await drawn();
  await enlarge.click();
  const dialog = page.getByRole("dialog", { name: "The bucket" });
  await expect.element(dialog.getByRole("button", { name: "Copy source" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
}, 60_000);

test("a wide diagram keeps its text at 12px on a phone and scrolls sideways", async () => {
  await page.viewport(360, 800);
  const { screen } = await drawn(chain(8, "LR"));
  const svg = drawing(screen);
  if (svg === null) throw new Error("no drawing");
  await expect.poll(() => smallestTextPx(svg)).toBeGreaterThanOrEqual(11.99);
  const region = screen.getByRole("region", { name: "The bucket, scrolls sideways" });
  await expect.element(region).toBeVisible();
  const frame = region.element();
  expect(frame.scrollWidth).toBeGreaterThan(frame.clientWidth);
  // The keyboard reaches it.
  await userEvent.tab();
  await expect.element(region).toHaveFocus();
  // Every part of it can be reached.
  frame.scrollLeft = frame.scrollWidth;
  expect(svg.getBoundingClientRect().right).toBeLessThanOrEqual(
    frame.getBoundingClientRect().right + 1,
  );
}, 60_000);

test("a diagram that nearly fits is shown whole; one far wider keeps 12px and scrolls", async () => {
  const screen = await render(
    <div data-testid="column">
      <Diagram source={chain(8, "LR")} title="The bucket" />
    </div>,
  );
  await expect.poll(() => drawing(screen), { timeout: 45_000 }).not.toBeNull();
  const svg = drawing(screen);
  const column = screen.getByTestId("column").element();
  const frame = svg?.parentElement?.parentElement;
  if (!svg || !frame || !(column instanceof HTMLElement)) throw new Error("no drawing");
  // Widths taken from the drawing itself, so they hold whatever font measures its boxes. The 26px
  // are the frame's own padding and border.
  const own = svg.viewBox.baseVal.width;
  column.style.width = `${Math.ceil(own * 0.87) + 26}px`;
  await expect.poll(() => frame.scrollWidth - frame.clientWidth).toBeLessThanOrEqual(0);
  expect(smallestTextPx(svg)).toBeGreaterThanOrEqual(10.99);
  expect(smallestTextPx(svg)).toBeLessThan(12);
  column.style.width = `${Math.ceil(own * 0.7) + 26}px`;
  await expect.poll(() => smallestTextPx(svg)).toBeGreaterThanOrEqual(11.99);
  expect(frame.scrollWidth).toBeGreaterThan(frame.clientWidth);
}, 60_000);

test("a tall diagram is as tall as its drawing, never shrunk to a height", async () => {
  const { screen } = await drawn(chain(12, "TD"));
  const svg = drawing(screen);
  if (svg === null) throw new Error("no drawing");
  await expect.poll(() => smallestTextPx(svg)).toBeGreaterThanOrEqual(12.9);
  expect(svg.getBoundingClientRect().height).toBeGreaterThan(window.innerHeight);
}, 60_000);

test("Fit enlarges a small drawing, and the percentage goes back to its own size", async () => {
  const { enlarge } = await drawn();
  await enlarge.click();
  const dialog = page.getByRole("dialog", { name: "The bucket" });
  const zoom = dialog.getByRole("status", { name: "Zoom" });
  const percent = () => Number.parseInt(zoom.element().textContent ?? "", 10);
  await expect.poll(percent).toBeGreaterThan(100);
  const fitted = percent();
  await dialog.getByRole("button", { name: "Actual size" }).click();
  await expect.element(zoom).toHaveTextContent("100%");
  await dialog.getByRole("button", { name: "Zoom in" }).click();
  await expect.element(zoom).toHaveTextContent("125%");
  await userEvent.keyboard("-");
  await expect.element(zoom).toHaveTextContent("100%");
  await userEvent.keyboard("0");
  await expect.poll(percent).toBe(fitted);
}, 60_000);

test("on a phone the lightbox opens a wide drawing at a readable size, from its start", async () => {
  await page.viewport(360, 800);
  const { enlarge } = await drawn(chain(8, "LR"));
  await enlarge.click();
  const dialog = page.getByRole("dialog", { name: "The bucket" });
  const zoom = dialog.getByRole("status", { name: "Zoom" });
  await expect
    .poll(() => Number.parseInt(zoom.element().textContent ?? "", 10))
    .toBeGreaterThan(90);
  const svg = dialog.element().querySelector("svg[id]");
  const stage = svg?.closest(".touch-none");
  if (svg === null || stage === null || stage === undefined) throw new Error("no stage");
  expect(svg.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    stage.getBoundingClientRect().left,
  );
}, 60_000);

test("a diagram is drawn again in the page's colours when the page turns dark", async () => {
  const { screen } = await drawn();
  const before = drawing(screen)?.outerHTML;
  const light = themeVariables("light")["background"];
  document.documentElement.classList.add("dark");
  try {
    await expect.poll(() => drawing(screen)?.outerHTML, { timeout: 45_000 }).not.toBe(before);
    expect(themeVariables("dark")["background"]).not.toBe(light);
  } finally {
    document.documentElement.classList.remove("dark");
  }
}, 60_000);

test("the placeholder stands taller for more edges, between 160 and 480px", () => {
  expect(placeholderHeight("flowchart LR\n  a --> b")).toBe(160);
  expect(placeholderHeight(`flowchart LR\n${"  a --> b\n".repeat(5)}`)).toBe(300);
  expect(placeholderHeight(`flowchart LR\n${"  a --> b\n".repeat(20)}`)).toBe(480);
});

test("a diagram with more than 500 edges is not drawn", async () => {
  const edges = Array.from({ length: 501 }, (_, i) => `  a${i} --> b${i}`).join("\n");
  await expect(renderDiagram(`flowchart LR\n${edges}`)).rejects.toThrow(/501 edges/);
}, 60_000);
