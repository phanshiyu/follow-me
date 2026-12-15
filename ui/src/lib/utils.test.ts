import { expect, test } from "vitest";
import { cn } from "./utils.ts";

test("Margin's type sizes merge as sizes, so a colour beside one survives", () => {
  expect(cn("text-muted-foreground text-ui")).toBe("text-muted-foreground text-ui");
  expect(cn("text-primary-foreground", "text-[13px]", "text-caption")).toBe(
    "text-primary-foreground text-caption",
  );
  expect(cn("text-ochre-ink", "text-vermilion")).toBe("text-vermilion");
});
