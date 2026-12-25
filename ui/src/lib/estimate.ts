// About how tall a commit's body will be once drawn, for while it is off screen and skipped. The
// closer this is, the less the page moves when a commit is drawn above the reader. The figures are
// the page's own: rows of 20px that wrap, folded context, and the bars around them.

import { asText } from "./bytes.ts";
import { bodyOf, type FileGroup, noteOf } from "./commit.ts";
import { FIRST_ROWS, foldContext, LONG_HUNK, ownersOf, rowsOf } from "./rows.ts";
import type { HunkLine, ProjectedCommit, TextHunk, UnitId } from "./wire.ts";

/** One line of code, and one gap or fold between rows. */
const LINE = 20;
const FOLD = 28;
/** A hunk's caption and the padding round its rows; a file's first caption is shorter. */
const CAPTION = 44;
const FIRST_CAPTION = 12;
/** A file's bar and the space after the file. */
const FILE = 52;
/** The space between a file's hunks, and between the blocks of a commit. */
const PART = 4;
const LATER = 16;
const BLOCK = 16;
/** The room over a commit's body, the chapter's one-row end, and a note in the text column. */
const TOP = 20;
const END = 72;
const NOTE = 43;
/** A character of the code face, and what a row spends beside its code: numbers, sign, padding. */
const CHARACTER = 7.8;
const BESIDE = 136;
/** A line of the commit message, and how many characters it holds. */
const PROSE_LINE = 27;
const PROSE_MEASURE = 66;

/** How many lines a row of code takes in a column of `columns`, hanging under its indent. */
function linesOf(line: HunkLine, columns: number): number {
  const text = asText(line.text.replace(/\n$/, "")).replaceAll("\t", "    ");
  if (text.length <= columns) return 1;
  const indent = (/^ */.exec(text)?.[0].length ?? 0) + 4;
  return 1 + Math.ceil((text.length - columns) / Math.max(8, columns - indent));
}

function hunkHeight(
  hunk: TextHunk,
  commit: number,
  owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>,
  columns: number,
): number {
  const none = new Set<number>();
  const all = foldContext(rowsOf(hunk.body, ownersOf(hunk, owners), commit), none, none);
  const long = all.length > LONG_HUNK;
  let height = CAPTION + (long ? FOLD : 0);
  for (const row of long ? all.slice(0, FIRST_ROWS) : all) {
    const line = row.kind === "line" ? hunk.body[row.line] : undefined;
    height += line === undefined ? FOLD : LINE * linesOf(line, columns);
  }
  return height;
}

/**
 * The height of a commit's body. `width` is the text column's, null before it is measured, and
 * `margin` says the notes sit beside the column rather than in it.
 */
export function estimatedHeight(
  commit: ProjectedCommit,
  files: readonly FileGroup[],
  owners: ReadonlyMap<UnitId, ReadonlyMap<number, number>>,
  width: number | null,
  margin: boolean,
): number {
  // On a phone the code scrolls sideways instead of wrapping.
  const columns =
    width === null || window.innerWidth < 640
      ? Number.POSITIVE_INFINITY
      : Math.max(20, Math.floor((width - BESIDE) / CHARACTER));
  const body = bodyOf(commit.message);
  let height = TOP + END;
  if (body !== "") height += BLOCK + PROSE_LINE * Math.ceil(body.length / PROSE_MEASURE);
  if (!margin && noteOf(commit) !== null) height += NOTE;
  const bare = files.map((file) => file.parts.every((part) => part.unit.kind !== "hunk"));
  files.forEach((file, i) => {
    // A file with nothing to read is its bar alone, and two such files stack with no gap.
    height += bare[i] === true && bare[i + 1] === true ? FILE - BLOCK : FILE;
    let hunks = 0;
    for (const { unit } of file.parts) {
      if (unit.kind !== "hunk") continue;
      height +=
        PART +
        (hunks > 0 ? LATER : -FIRST_CAPTION) +
        hunkHeight(unit, commit.index, owners, columns);
      hunks += 1;
    }
  });
  return height;
}
