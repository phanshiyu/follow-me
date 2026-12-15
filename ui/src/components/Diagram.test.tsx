import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../index.css";
import { placeholderHeight, themeVariables } from "../lib/mermaid.ts";
import { Diagram } from "./Diagram.tsx";

const SOURCE = "flowchart LR\n  a[Request] --> b{take}\n  b --> c[Allowed]";

async function drawn() {
  const screen = await render(<Diagram source={SOURCE} title="The bucket" />);
  const enlarge = screen.getByRole("button", { name: "Enlarge The bucket" });
  await expect
    .poll(() => enlarge.element().querySelector("svg"), { timeout: 45_000 })
    .not.toBeNull();
  return { screen, enlarge };
}

test("a diagram is a captioned figure with its source behind a disclosure", async () => {
  const { screen } = await drawn();
  expect(screen.container.querySelector("figcaption")?.textContent).toBe("The bucket");
  await screen.getByText("Diagram source").click();
  await expect.element(screen.getByText(/a\[Request\] --> b\{take\}/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Copy diagram source" })).toBeVisible();
}, 60_000);

test("the lightbox fits without upscaling, and zooms in and out", async () => {
  const { enlarge } = await drawn();
  await enlarge.click();
  const dialog = page.getByRole("dialog", { name: "The bucket" });
  const zoom = dialog.getByRole("status", { name: "Zoom" });
  await expect.element(zoom).toHaveTextContent("100%");
  await dialog.getByRole("button", { name: "Zoom in" }).click();
  await expect.element(zoom).toHaveTextContent("125%");
  await userEvent.keyboard("-");
  await expect.element(zoom).toHaveTextContent("100%");
  await userEvent.keyboard("-");
  await expect.element(zoom).toHaveTextContent("80%");
  await dialog.getByRole("button", { name: "Fit" }).click();
  await expect.element(zoom).toHaveTextContent("100%");
}, 60_000);

test("a diagram is drawn again in the page's colours when the page turns dark", async () => {
  const { enlarge } = await drawn();
  const before = enlarge.element().innerHTML;
  const light = themeVariables("light")["background"];
  document.documentElement.classList.add("dark");
  try {
    await expect.poll(() => enlarge.element().innerHTML, { timeout: 45_000 }).not.toBe(before);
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
