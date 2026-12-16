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

/**
 * A thread that spans the text column and the margin. No note shares a line with it: notes whose
 * rows come after it start below it, and it moves down out of the way of a note above it.
 */
export type MarginBarrier = {
  /** Top and bottom edges in the commit's coordinates, without any room the margin added. */
  readonly top: number;
  readonly bottom: number;
  /** Index into the blocks, or null for one that no block holds. */
  readonly block: number | null;
};

export type MarginLayout = {
  /** Each note's top, in the order the items came. */
  readonly tops: readonly number[];
  /** Room added under each block so its notes end before what follows it. */
  readonly pads: readonly number[];
  /** Room added above each barrier so the notes before it end before it starts. */
  readonly lifts: readonly number[];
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
 *
 * A barrier is met in the order of the page: before the first note whose row is at or below its
 * top, or once its block is behind. A note above that runs into it lifts it, and everything after
 * it, just clear; the notes after it start at its bottom edge. The thread's card keeps its own
 * margin inside the barrier, so neither side needs the gap.
 */
export function layoutMargin(
  blocks: readonly MarginBlock[],
  items: readonly MarginItem[],
  barriers: readonly MarginBarrier[] = [],
  gap: number = NOTE_GAP,
): MarginLayout {
  const tops: number[] = items.map(() => 0);
  const pads: number[] = blocks.map(() => 0);
  const lifts: number[] = barriers.map(() => 0);
  const last = blocks.length - 1;
  // Something with no block goes with the block whose span it starts in, or between blocks.
  const blockAt = (block: number | null, y: number): number => {
    if (block !== null) return block;
    const inside = blocks.findIndex((b) => y >= b.top && y < b.bottom);
    if (inside >= 0) return inside;
    const after = blocks.findIndex((b) => b.top > y);
    return after < 0 ? blocks.length : after - 0.5;
  };
  const order = items
    .map((item, i) => ({ item, i, block: blockAt(item.block, item.want) }))
    .sort((a, b) => a.block - b.block || a.i - b.i);
  const ahead = barriers
    .map((barrier, i) => ({ barrier, i, block: blockAt(barrier.block, barrier.top) }))
    .sort((a, b) => a.block - b.block || a.barrier.top - b.barrier.top);
  let shift = 0;
  let floor = Number.NEGATIVE_INFINITY;
  let floorBlock = Number.NEGATIVE_INFINITY;
  /** The space the next note keeps from what is above it: none under a barrier. */
  let spacing = gap;
  let closed = false;
  const close = () => {
    const end = blocks[last];
    if (closed || end === undefined) return;
    closed = true;
    const pad = Math.max(0, floor - (end.bottom + shift));
    pads[last] = (pads[last] ?? 0) + pad;
    shift += pad;
  };
  /** Meets every barrier before a note of `block` whose row is at `want`. */
  const meet = (block: number, want: number) => {
    while (ahead[0] !== undefined) {
      const { barrier, i, block: at } = ahead[0];
      if (at > block || (at === block && barrier.top > want)) return;
      ahead.shift();
      const lift = Math.max(0, floor - (barrier.top + shift));
      lifts[i] = lift;
      shift += lift;
      floor = barrier.bottom + shift;
      floorBlock = at;
      spacing = 0;
    }
  };
  for (const { item, i, block } of order) {
    meet(block, item.want);
    if (block > last) close();
    let top = item.want + shift;
    const room = floor + spacing;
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
    spacing = gap;
  }
  meet(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
  close();
  return { tops, pads, lifts };
}

/**
 * A y measured on the page as it stands, taken back to where it would be with no room added:
 * every room that ends at or above it has pushed it down by its pad. A block's room ends at the
 * block's bottom; a barrier's ends where its content starts.
 */
export function unpadded(
  y: number,
  blocks: readonly { readonly bottom: number; readonly pad: number }[],
): number {
  let lift = 0;
  for (const block of blocks) if (block.bottom <= y + 0.5) lift += block.pad;
  return y - lift;
}
