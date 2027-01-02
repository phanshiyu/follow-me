import { expect, test } from "vitest";
import { noticesText } from "./notices.ts";

const bundled = { name: "a", version: "1.0.0", licence: "MIT", texts: ["Copyright A"] };

test("a bundled package with no licence text, or a licence not allowed, stops the build", () => {
  expect(() => noticesText([{ ...bundled, texts: [] }])).toThrow("a 1.0.0: no licence text");
  expect(() => noticesText([{ ...bundled, licence: "GPL-3.0" }])).toThrow(
    '"GPL-3.0" is not allowed',
  );
  expect(() => noticesText([{ ...bundled, licence: "MIT AND GPL-3.0" }])).toThrow("not allowed");
  expect(noticesText([{ ...bundled, licence: "(GPL-3.0 OR Apache-2.0)" }])).toContain(
    "Copyright A",
  );
});
