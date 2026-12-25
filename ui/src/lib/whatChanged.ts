// A small diff of what the reviewer commented on against the rows now at that place. Pure.

import type { HunkLine } from "./wire.ts";

export type DiffLine = { readonly op: " " | "-" | "+"; readonly text: string };

export const MAX_DIFF_LINES = 6;

/** The text of the picked rows the new plan still has: removed rows are not there any more. */
export function newRows(body: readonly HunkLine[], offsets: readonly number[]): string[] {
  return offsets.flatMap((i) => {
    const line = body[i];
    return line === undefined || line.op === "-" ? [] : [line.text.replace(/\n$/, "")];
  });
}

/**
 * The rows the new plan has at a place when it names only the place: the run of added rows around
 * it, or the row alone when it is context. Capped at the diff's size.
 */
export function nearRows(body: readonly HunkLine[], row: number): number[] {
  if (body[row]?.op !== "+") return body[row]?.op === undefined ? [] : [row];
  let from = row;
  let to = row;
  while (body[from - 1]?.op === "+") from -= 1;
  while (body[to + 1]?.op === "+") to += 1;
  return Array.from({ length: Math.min(to - from + 1, MAX_DIFF_LINES) }, (_, i) => from + i);
}

/** A line diff by longest common subsequence, ignoring trailing space. */
function lineDiff(before: readonly string[], after: readonly string[]): DiffLine[] {
  const same = (a: string | undefined, b: string | undefined) => a?.trimEnd() === b?.trimEnd();
  const table = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      const row = table[i] ?? [];
      row[j] = same(before[i], after[j])
        ? (table[i + 1]?.[j + 1] ?? 0) + 1
        : Math.max(table[i + 1]?.[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    const old = before[i];
    const now = after[j];
    if (old !== undefined && now !== undefined && same(old, now)) {
      out.push({ op: " ", text: now });
      i += 1;
      j += 1;
    } else if (
      old !== undefined &&
      (now === undefined || (table[i + 1]?.[j] ?? 0) >= (table[i]?.[j + 1] ?? 0))
    ) {
      out.push({ op: "-", text: old });
      i += 1;
    } else if (now !== undefined) {
      out.push({ op: "+", text: now });
      j += 1;
    }
  }
  return out;
}

/** Rows with the blank ones at either end left off, so a diff never opens on a bare sign. */
function trimmed(lines: readonly string[]): readonly string[] {
  const first = lines.findIndex((line) => line.trim() !== "");
  return first === -1 ? [] : lines.slice(first, lines.findLastIndex((l) => l.trim() !== "") + 1);
}

/**
 * The old quoted lines against the new rows, at most six lines: unchanged lines at the start go
 * first, then whatever does not fit is counted in `more`. Null when nothing differs or there are
 * no old lines to compare.
 */
export function whatChanged(
  quoted: readonly string[],
  now: readonly string[],
): { readonly lines: readonly DiffLine[]; readonly more: number } | null {
  if (quoted.length === 0) return null;
  const all = lineDiff(trimmed(quoted), trimmed(now));
  const firstChange = all.findIndex((l) => l.op !== " ");
  if (firstChange === -1) return null;
  // Keep one line of lead-in when there is one, so the change reads in place.
  const rest = all.slice(Math.max(0, firstChange - 1));
  const lines = rest.slice(0, MAX_DIFF_LINES);
  return { lines, more: rest.length - lines.length };
}
