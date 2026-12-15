import { afterEach, beforeEach } from "vitest";
import { render } from "vitest-browser-react";
import "../index.css";
import { Handoff } from "../components/Handoff.tsx";
import { ReviewPage } from "../components/ReviewPage.tsx";
import type { State } from "../lib/wire.ts";
import { ReviewProvider } from "../store.tsx";
import { type FakeServer, fakeServer } from "./server.ts";

let current: FakeServer | null = null;
// A comment box saves its words to sessionStorage as it unmounts, which can be after afterEach.
beforeEach(() => sessionStorage.clear());
afterEach(() => {
  current?.restore();
  current = null;
  localStorage.clear();
  sessionStorage.clear();
});

/** The review page over a fake server holding this state; `routes` answers more before it loads. */
export async function renderReview(state: State, routes?: (server: FakeServer) => void) {
  const server = fakeServer(state);
  current = server;
  routes?.(server);
  const screen = await render(
    <ReviewProvider initial={state}>
      <ReviewPage />
    </ReviewProvider>,
  );
  return { screen, server };
}

/** The hand-off page over a fake server that reports these items. */
export async function renderHandoff(state: State, items: readonly unknown[]) {
  const server = fakeServer(state);
  current = server;
  server.on("GET", "/api/report?format=json", () => items);
  const screen = await render(
    <ReviewProvider initial={state}>
      <Handoff />
    </ReviewProvider>,
  );
  return { screen, server };
}
