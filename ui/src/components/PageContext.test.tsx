import { afterEach, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { PageProvider, useCurrent, usePage } from "../page.tsx";
import { ReviewProvider } from "../store.tsx";
import { aState } from "../test/factories.ts";
import { type FakeServer, fakeServer } from "../test/server.ts";

let server: FakeServer | null = null;
afterEach(() => {
  server?.restore();
  server = null;
  window.scrollTo(0, 0);
});

const renders = { page: 0, current: 0 };

function PageReader() {
  usePage();
  renders.page += 1;
  return null;
}

function CurrentReader() {
  const current = useCurrent();
  renders.current += 1;
  return <output aria-label="current">{current}</output>;
}

test("scrolling to another commit renders what shows the current commit, not every page reader", async () => {
  const state = aState();
  server = fakeServer(state);
  await render(
    <ReviewProvider initial={state}>
      <PageProvider>
        <PageReader />
        <CurrentReader />
        {state.commits.map((c) => (
          <section key={c.index} id={`commit-${c.index + 1}`} data-commit={c.index}>
            <div style={{ height: 2000 }} />
          </section>
        ))}
      </PageProvider>
    </ReviewProvider>,
  );
  const before = renders.page;
  window.scrollTo(0, 2100);
  await expect.poll(() => document.querySelector("output")?.textContent).toBe("1");
  expect(renders.page).toBe(before);
});
