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
