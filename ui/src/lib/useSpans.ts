import { useEffect, useState } from "react";
import { highlightBody, languageFor, type Span } from "./highlight.ts";
import { prismFor } from "./prism.ts";
import type { HunkLine, TextHunk } from "./wire.ts";

type BodyLine = Pick<HunkLine, "op" | "text">;

/** What has been highlighted already, so colour that returns to a hunk costs no second pass. */
const done = new WeakMap<readonly BodyLine[], Span[][] | null>();

/**
 * Coloured spans per line of a file's code once its grammar has loaded; null keeps it plain, as
 * it does while `wanted` is false.
 */
export function useCodeSpans(
  path: string,
  body: readonly BodyLine[],
  wanted = true,
): Span[][] | null {
  const [, loaded] = useState(0);
  useEffect(() => {
    const language = languageFor(path);
    if (language === null || !wanted || done.has(body)) return;
    let live = true;
    void prismFor(language).then((prism) => {
      const grammar = prism?.languages[language];
      if (!live || prism === null || grammar === undefined) return;
      done.set(
        body,
        highlightBody(body, (text) => prism.tokenize(text, grammar)),
      );
      loaded((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, [path, body, wanted]);
  return wanted ? (done.get(body) ?? null) : null;
}

/** Coloured spans per row of a hunk; null keeps the rows plain. */
export function useSpans(hunk: TextHunk, wanted: boolean): Span[][] | null {
  return useCodeSpans(hunk.path, hunk.body, wanted);
}
