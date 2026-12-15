import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import "./index.css";
import { App } from "./App.tsx";
import { aState } from "./test/factories.ts";
import { type FakeServer, fakeServer } from "./test/server.ts";

let server: FakeServer | null = null;
afterEach(() => {
  server?.restore();
  server = null;
});

test("a slow load shows the page's outline, busy, then the review", async () => {
  server = fakeServer(aState());
  const held: { answer?: () => void } = {};
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    new Promise((resolve) => {
      held.answer = () => resolve(realFetch(input, init));
    });
  await render(<App />);
  const loading = page.getByRole("main", { name: "Loading the review" });
  await expect.element(loading).toHaveAttribute("aria-busy", "true");
  expect(document.querySelector("[data-skeleton]")).toBeNull();
  await expect.poll(() => document.querySelector("[data-skeleton]")).not.toBeNull();
  globalThis.fetch = realFetch;
  held.answer?.();
  await expect.element(page.getByRole("heading", { level: 1 })).toHaveTextContent("feature → main");
});

test("a review that cannot load says so in a card that leads to every session", async () => {
  server = fakeServer(aState());
  server.setDown(true);
  await render(<App />);
  await expect
    .element(page.getByRole("heading", { name: "This review isn't available" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "All sessions" }))
    .toHaveAttribute("href", "/");
});
