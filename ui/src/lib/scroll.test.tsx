import { afterEach, expect, test } from "vitest";
import { scrollSettled } from "./scroll.ts";

const frames = async (count: number) => {
  for (let i = 0; i < count; i++) await new Promise((done) => requestAnimationFrame(done));
};

afterEach(() => {
  document.body.replaceChildren();
  window.scrollTo(0, 0);
});

test("a jump whose target leaves the page stops correcting", async () => {
  const room = document.createElement("div");
  room.style.height = "5000px";
  const target = document.createElement("div");
  target.style.cssText = "position: absolute; top: 3000px; height: 20px";
  document.body.append(room, target);
  scrollSettled(target, () => target.getBoundingClientRect().top - 100);
  const landed = window.scrollY;
  expect(landed).toBeGreaterThan(2000);
  target.remove();
  await frames(12);
  expect(window.scrollY).toBe(landed);
});

/** Lets the frame being made be painted: a task runs only after it. */
const painted = () => new Promise((done) => setTimeout(done));

/** A page with something to grow above a target, which starts 100px down the screen. */
function reading() {
  const above = document.createElement("div");
  above.style.height = "3000px";
  const target = document.createElement("div");
  target.style.height = "20px";
  const below = document.createElement("div");
  below.style.height = "3000px";
  document.body.append(above, target, below);
  const off = () => target.getBoundingClientRect().top - 100;
  return { above, target, off };
}

test("a jump's target never shows out of place, even as something above it takes its size", async () => {
  const { above, target, off } = reading();
  scrollSettled(target, off);
  // Registered after the jump's own frame callback, so it changes the page once that has run, as a
  // commit the browser draws late does.
  await new Promise((done) => requestAnimationFrame(done));
  above.style.height = "3227px";
  await painted();
  expect(Math.abs(off())).toBeLessThan(1);
});
