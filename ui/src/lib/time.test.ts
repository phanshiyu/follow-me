import { expect, test } from "vitest";
import { ago, timeOf } from "./time.ts";

const now = Date.parse("2026-12-16T12:00:00.000Z");
const before = (ms: number) => now - ms;

test("ago reads the way a person says it", () => {
  expect(ago(before(5_000), now)).toBe("just now");
  expect(ago(before(3 * 60_000 + 10_000), now)).toBe("3 min ago");
  expect(ago(before(2 * 3_600_000), now)).toBe("2 h ago");
  expect(ago(before(30 * 3_600_000), now)).toBe("yesterday");
  expect(ago(before(4 * 86_400_000), now)).toBe("4 days ago");
  expect(ago(before(20 * 86_400_000), now)).toMatch(/26|Nov/);
});

test("a time a little ahead of the clock still reads as just now", () => {
  expect(ago(now + 4_000, now)).toBe("just now");
});

test("timeOf parses wire timestamps and refuses junk", () => {
  expect(timeOf("2026-12-16T12:00:00.000Z")).toBe(now);
  expect(timeOf("soon")).toBeNull();
});
