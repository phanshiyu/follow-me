// The names a new comment keeps of its rows, so the server can follow them through saves.

import type { Anchor, RowId } from "./wire.ts";

/** How many rows on each side are remembered, in case all the picked ones go. */
const NEAR = 6;

/** As many names as the server takes for one comment. */
const MOST = 5_000;

/** A hunk anchor with its rows named; a comment on a whole hunk names all of them. */
export function followable(anchor: Anchor, ids: readonly RowId[] | undefined): Anchor {
  if (anchor.kind !== "hunk" || ids === undefined || ids.length === 0) return anchor;
  if (anchor.offsets === undefined) return { ...anchor, rows: ids.slice(0, MOST) };
  return { ...anchor, ...rowsAround(ids, anchor.offsets) };
}

/** The names of rows picked by body index, and of those around them, nearest first. */
function rowsAround<Id extends string>(
  ids: readonly Id[],
  offsets: readonly number[],
): { readonly rows: readonly Id[]; readonly near: readonly Id[] } {
  const picked = new Set(offsets);
  const first = Math.min(...offsets);
  const last = Math.max(...offsets);
  const near: number[] = [];
  for (let step = 1; step <= NEAR; step++) {
    for (const at of [last + step, first - step]) {
      if (at >= 0 && at < ids.length && !picked.has(at)) near.push(at);
    }
  }
  const named = (at: readonly number[]) => at.flatMap((i) => ids[i] ?? []);
  return { rows: named(offsets), near: named(near) };
}
