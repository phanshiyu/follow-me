import { useEffect, useState } from "react";
import { asText } from "./bytes.ts";
import { highlightBody, languageFor, type Span } from "./highlight.ts";
import { prismFor, prismLoaded } from "./prism.ts";
import type { HunkLine, TextHunk } from "./wire.ts";

type BodyLine = Pick<HunkLine, "op" | "text">;
type Prism = typeof import("prismjs");

/** What has been highlighted already, so colour that returns to a hunk costs no second pass. */
const done = new WeakMap<readonly BodyLine[], Span[][] | null>();

/** Highlights a body once; false when the language has no grammar to do it with. */
function colour(body: readonly BodyLine[], language: string, prism: Prism): boolean {
  const grammar = prism.languages[language];
  if (grammar === undefined) return false;
  done.set(
    body,
    highlightBody(body, (text) => prism.tokenize(text, grammar)),
  );
  return true;
}

/**
 * Coloured spans per line of a file's code, given as text, once its grammar has loaded; null keeps
 * it plain, as it does while `wanted` is false. With the grammar already in, a body is coloured as
 * it is first drawn, so a saved line never shows the code plain and then coloured.
 */
export function useCodeSpans(
  path: string,
  body: readonly BodyLine[],
  wanted = true,
): Span[][] | null {
  const [, redraw] = useState(0);
  const language = languageFor(path);
  const ready = wanted && language !== null && !done.has(body) ? prismLoaded(language) : null;
  if (ready !== null && language !== null) colour(body, language, ready);
  useEffect(() => {
    if (language === null || !wanted || done.has(body)) return;
    let live = true;
    void prismFor(language).then((prism) => {
      if (live && prism !== null && colour(body, language, prism)) redraw((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, [language, body, wanted]);
  return wanted ? (done.get(body) ?? null) : null;
}

/** A hunk's rows as text, the same array each time, which is what colour is remembered by. */
const read = new WeakMap<readonly BodyLine[], readonly BodyLine[]>();
function textOf(body: readonly BodyLine[]): readonly BodyLine[] {
  const known = read.get(body);
  if (known !== undefined) return known;
  const lines = body.map(({ op, text }) => ({ op, text: asText(text) }));
  read.set(body, lines);
  return lines;
}

/** Coloured spans per row of a hunk; null keeps the rows plain. */
export function useSpans(hunk: TextHunk, wanted: boolean): Span[][] | null {
  return useCodeSpans(hunk.path, textOf(hunk.body), wanted);
}
