// Where the margin's notes go. Pure: positions in, positions out.

/** A stretch of the text column whose notes stay beside it: a commit's opening, or one hunk. */
export type MarginBlock = {
  /** Top and bottom edges in the commit's coordinates, without any room the margin added. */
  readonly top: number;
  readonly bottom: number;
};

/** One note: the height it takes and the y it would like, the top of the row it is about. */
export type MarginItem = {
  readonly want: number;
  readonly height: number;
  /** Index into the blocks, or null for a note that no block holds. */
  readonly block: number | null;
};

export type MarginLayout = {
  /** Each note's top, in the order the items came. */
  readonly tops: readonly number[];
  /** Room added under each block so its notes end before what follows it. */
  readonly pads: readonly number[];
};

/** Space between two stacked notes. */
export const NOTE_GAP = 8;

/**
 * Sets each note at its row, or just under the note above when they would overlap, and grows a
 * block whose notes run past its end. Notes keep their reading order: a later note never sits
 * above an earlier one. Growing a block moves everything after it down, so later wants shift by
 * the room added so far.
 */
export function layoutMargin(
  blocks: readonly MarginBlock[],
  items: readonly MarginItem[],
  gap: number = NOTE_GAP,
): MarginLayout {
  const tops: number[] = items.map(() => 0);
  const pads: number[] = blocks.map(() => 0);
  let shift = 0;
  let floor = Number.NEGATIVE_INFINITY;
  // Items in reading order; an item with no block goes with the block whose span it starts in.
  const order = items.map((item, i) => ({ item, i }));
  const blockOf = (item: MarginItem): number => {
    if (item.block !== null) return item.block;
    const inside = blocks.findIndex((b) => item.want >= b.top && item.want < b.bottom);
    if (inside >= 0) return inside;
    const after = blocks.findIndex((b) => b.top > item.want);
    return after < 0 ? blocks.length : after - 0.5;
  };
  order.sort((a, b) => blockOf(a.item) - blockOf(b.item) || a.i - b.i);
  let at = 0;
  const place = (until: number) => {
    while (at < order.length) {
      const next = order[at];
      if (next === undefined || blockOf(next.item) > until) return;
      const top = Math.max(next.item.want + shift, floor + gap);
      tops[next.i] = top;
      floor = top + next.item.height;
      at += 1;
    }
  };
  blocks.forEach((block, b) => {
    place(b - 0.5);
    const before = floor;
    place(b);
    const end = block.bottom + shift;
    const pad = floor > before ? Math.max(0, floor - end) : 0;
    pads[b] = pad;
    shift += pad;
  });
  place(Number.POSITIVE_INFINITY);
  return { tops, pads };
}

/**
 * A y measured on the page as it stands, taken back to where it would be with no room added:
 * every block that ends at or above it has pushed it down by its pad.
 */
export function unpadded(
  y: number,
  blocks: readonly { readonly bottom: number; readonly pad: number }[],
): number {
  let lift = 0;
  for (const block of blocks) if (block.bottom <= y + 0.5) lift += block.pad;
  return y - lift;
}
