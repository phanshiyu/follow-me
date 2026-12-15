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
 * Sets each note level with its row, or just under the note above when they would overlap, in
 * reading order: a later note never sits above an earlier one. Notes may run on past their own
 * block while nothing below needs the room. When a note would be pushed off its row by notes from
 * an earlier block, the block just before its own grows instead, so the note and its row move
 * down together; and the last block grows so no note runs out of the commit. A pad moves everything
 * after it, so later wants shift by the room added so far.
 */
export function layoutMargin(
  blocks: readonly MarginBlock[],
  items: readonly MarginItem[],
  gap: number = NOTE_GAP,
): MarginLayout {
  const tops: number[] = items.map(() => 0);
  const pads: number[] = blocks.map(() => 0);
  const last = blocks.length - 1;
  // An item with no block goes with the block whose span it starts in, or between blocks.
  const blockOf = (item: MarginItem): number => {
    if (item.block !== null) return item.block;
    const inside = blocks.findIndex((b) => item.want >= b.top && item.want < b.bottom);
    if (inside >= 0) return inside;
    const after = blocks.findIndex((b) => b.top > item.want);
    return after < 0 ? blocks.length : after - 0.5;
  };
  const order = items
    .map((item, i) => ({ item, i, block: blockOf(item) }))
    .sort((a, b) => a.block - b.block || a.i - b.i);
  let shift = 0;
  let floor = Number.NEGATIVE_INFINITY;
  let floorBlock = Number.NEGATIVE_INFINITY;
  let closed = false;
  const close = () => {
    const end = blocks[last];
    if (closed || end === undefined) return;
    closed = true;
    const pad = Math.max(0, floor - (end.bottom + shift));
    pads[last] = (pads[last] ?? 0) + pad;
    shift += pad;
  };
  for (const { item, i, block } of order) {
    if (block > last) close();
    let top = item.want + shift;
    const room = floor + gap;
    if (top < room) {
      const before = block - 1;
      if (Number.isInteger(block) && block > floorBlock && before >= 0 && before < last) {
        pads[before] = (pads[before] ?? 0) + (room - top);
        shift += room - top;
      }
      top = room;
    }
    tops[i] = top;
    floor = top + item.height;
    floorBlock = block;
  }
  close();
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
