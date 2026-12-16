import { expect, test } from "vitest";
import { restingTop } from "./scroller.ts";

const frame = { scrollHeight: 2000, clientHeight: 500 };

test("a conversation rests at its bottom, where the newest words are", () => {
  expect(restingTop(frame, { top: 1800, height: 200 })).toBe(1500);
  expect(restingTop(frame, null)).toBe(1500);
});

test("a newest turn taller than the frame is shown from its first line", () => {
  expect(restingTop(frame, { top: 1200, height: 800 })).toBe(1200);
});

test("a conversation that fits rests at the top", () => {
  expect(restingTop({ scrollHeight: 300, clientHeight: 500 }, { top: 100, height: 200 })).toBe(0);
});
