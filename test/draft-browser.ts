/** A real browser on the real page, for tests that save and commit under a reader. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { type Review, type ReviewOptions, review } from "./draft-review.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const HEIGHT = 700;

/** Builds the page and starts Chrome for a test file; the returned function opens a review. */
export function browserPage() {
  let browser: Browser | undefined;
  /** Chrome and vite write under HOME, which the suite's own must not receive. */
  const home = mkdtempSync(join(tmpdir(), "follow-me-browser-"));
  const env = { ...process.env, HOME: home };
  before(async () => {
    // The server serves the built page. `npm test` builds it once, before the test files: they
    // run side by side, and two building into one folder would pull it from under each other.
    assert.ok(existsSync(join(ROOT, "ui/dist/index.html")), "run `npm run ui:build` first");
    browser = await chromium.launch({ channel: "chrome", env });
  });
  after(async () => {
    await browser?.close();
    rmSync(home, { recursive: true, force: true });
  });
  return async (
    t: TestContext,
    base: Readonly<Record<string, string>>,
    tip: Readonly<Record<string, string>>,
    options: ReviewOptions = {},
  ): Promise<{ r: Review; page: Page }> => {
    assert.ok(browser, "the browser did not start");
    const r = await review(t, base, tip, options);
    const page = await browser.newPage({ viewport: { width: 1280, height: HEIGHT } });
    t.after(() => page.close());
    await page.goto(r.url);
    // Chrome holds the reader's place by itself and Safari does not, so the page is tested without.
    await page.addStyleTag({ content: "* { overflow-anchor: none !important; }" });
    await page.getByRole("heading", { name: "commit 2" }).waitFor();
    return { r, page };
  };
}

/** A row of a file by the words on it. */
export const row = (page: Page, path: string, words: string): Locator =>
  page.locator(`[data-path="${path}"] [data-rid]`).filter({ hasText: words });

/** How far down the screen an element sits. */
export async function top(element: Locator): Promise<number> {
  const box = await element.boundingBox();
  assert.ok(box, "not drawn");
  return box.y;
}

/** Scrolls so that an element sits a third of the way down the screen. */
export async function readAt(element: Locator): Promise<void> {
  await element.scrollIntoViewIfNeeded();
  const offset = (await top(element)) - HEIGHT / 3;
  await element.page().mouse.wheel(0, offset);
  await element.page().waitForTimeout(500);
}

export const pick = async (element: Locator) => element.locator("[data-gutter]").click();
