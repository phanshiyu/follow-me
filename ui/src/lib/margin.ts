// Where the margin's notes go. Pure: positions in, positions out.

/** A stretch of the text column whose notes stay beside it: a commit's opening, or one hunk. */
export type MarginBlock = {
  /** Top and bottom edges in the commit's coordinates, without any room the margin added. */
  readonly top: number;
  readonly bottom: number;
  /**
   * Whether it may grow to keep the next block's note level with its row. A commit's opening does
   * not: room under its message would part it from the first file.
   */
  readonly grows: boolean;
};

/** One note: the height it takes and the y it would like, the top of the row it is about. */
export type MarginItem = {
  readonly want: number;
  readonly height: number;
  /** Index into the blocks, or null for a note that no block holds. */
  readonly block: number | null;
};

/** A thread or drawing that spans the text column and the margin: no note shares a line with it. */
export type MarginBarrier = {
  /** Top and bottom edges in the commit's coordinates, without any room the margin added. */
  readonly top: number;
  readonly bottom: number;
  /** Index into the blocks, or null for one that no block holds. */
  readonly block: number | null;
};

export type MarginLayout = {
  /** Each note's top, in the order the items came; meaningless for one set in line. */
  readonly tops: readonly number[];
  /** Notes that would run into something spanning, so they are set in the text column instead. */
  readonly inline: readonly boolean[];
  /** Room added under each block so the next block's note stays level with its row. */
  readonly pads: readonly number[];
  /** Room added after the commit's content so no note runs out of it. */
  readonly tail: number;
};

/** Space between two stacked notes, which have no box to keep them apart. */
export const NOTE_GAP = 16;

/**
 * Sets each note level with its row, or just under the note above when they would overlap, in
 * reading order: a later note never sits above an earlier one. Notes may run on past their own
 * block while nothing below needs the room. When a note would be pushed off its row by notes from
 * an earlier block, the block just before its own grows instead, so the note and its row move down
 * together.
 *
 * A barrier is met in the order of the page: before the first note whose row is at or below its
 * top, or once its block is behind. It never moves. A note that would run into it is set in line,
 * in the text column under its own row, so no blank stretch of code is ever made for a note. The
 * notes after a barrier start at its bottom edge.
 *
 * `end` is where the commit's own content ends. Notes may run on that far, past the last block and
 * beside the chapter's end; only what runs further adds room.
 */
export function layoutMargin(
  blocks: readonly MarginBlock[],
  items: readonly MarginItem[],
  barriers: readonly MarginBarrier[] = [],
  end: number = blocks.at(-1)?.bottom ?? 0,
  gap: number = NOTE_GAP,
): MarginLayout {
  const tops: number[] = items.map(() => 0);
  const inline: boolean[] = items.map(() => false);
  const pads: number[] = blocks.map(() => 0);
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
    .map((barrier) => ({ barrier, block: blockAt(barrier.block, barrier.top) }))
    .sort((a, b) => a.block - b.block || a.barrier.top - b.barrier.top);
  let shift = 0;
  let floor = Number.NEGATIVE_INFINITY;
  let floorBlock = Number.NEGATIVE_INFINITY;
  /** The space the next note keeps from what is above it: none under a barrier. */
  let spacing = gap;
  /** Passes every barrier that comes before a note of `block` whose row is at `want`. */
  const meet = (block: number, want: number) => {
    while (ahead[0] !== undefined) {
      const { barrier, block: at } = ahead[0];
      if (at > block || (at === block && barrier.top > want)) return;
      ahead.shift();
      floor = barrier.bottom + shift;
      floorBlock = at;
      spacing = 0;
    }
  };
  for (const { item, i, block } of order) {
    meet(block, item.want);
    let top = item.want + shift;
    const room = floor + spacing;
    let grow = 0;
    if (top < room) {
      const before = block - 1;
      if (Number.isInteger(block) && block > floorBlock && blocks[before]?.grows === true) {
        grow = room - top;
      }
      top = room;
    }
    const next = ahead[0];
    if (next !== undefined && top + item.height > next.barrier.top + shift + grow) {
      inline[i] = true;
      continue;
    }
    if (grow > 0) {
      pads[block - 1] = (pads[block - 1] ?? 0) + grow;
      shift += grow;
    }
    tops[i] = top;
    floor = top + item.height;
    floorBlock = block;
    spacing = gap;
  }
  const bottoms = items.flatMap((item, i) =>
    inline[i] === true ? [] : [(tops[i] ?? 0) + item.height],
  );
  return { tops, inline, pads, tail: Math.max(end + shift, ...bottoms) - (end + shift) };
}

/**
 * A y measured on the page as it stands, taken back to where it would be with no room added:
 * every block's room that ends at or above it has pushed it down by its pad.
 */
export function unpadded(
  y: number,
  blocks: readonly { readonly bottom: number; readonly pad: number }[],
): number {
  let added = 0;
  for (const block of blocks) if (block.bottom <= y + 0.5) added += block.pad;
  return y - added;
}
