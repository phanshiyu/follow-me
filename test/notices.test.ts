// The page is built from other people's code and fonts, and the package has to carry their licences. `npm test`
// builds the page first, so the file read here is that build's.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// One of each way code gets into the page: imported modules, a stylesheet's own imports, font files and copied
// components. A change to how the page is built that loses one of these would otherwise go unnoticed.
test("the built page's notices name what it is made from", () => {
  const notices = readFileSync(
    new URL("../ui/dist/THIRD-PARTY-NOTICES.txt", import.meta.url),
    "utf8",
  );
  for (const name of [
    "react",
    "mermaid",
    "dompurify",
    "tailwindcss",
    "tw-animate-css",
    "@fontsource-variable/geist",
    "@fontsource-variable/newsreader",
    "shadcn/ui",
  ]) {
    assert.match(notices, new RegExp(`^${name}( [\\w.-]+)? \\(`, "m"), name);
  }
});
