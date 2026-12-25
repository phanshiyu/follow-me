import { describe, expect, it } from "vitest";
import { layoutMargin, type MarginBlock, unpadded } from "./margin.ts";

const block = (top: number, bottom: number): MarginBlock => ({ top, bottom, grows: true });
/** A commit's opening: its message and what is drawn under it. */
const opening = (top: number, bottom: number): MarginBlock => ({ top, bottom, grows: false });

describe("layoutMargin", () => {
  it("sets each note level with its row when there is room", () => {
    const { tops, pads, tail } = layoutMargin(
      [block(0, 400)],
      [
        { want: 40, height: 60, block: 0 },
        { want: 200, height: 60, block: 0 },
      ],
    );
    expect(tops).toEqual([40, 200]);
    expect(pads).toEqual([0]);
    expect(tail).toBe(0);
  });

  it("moves a note that would overlap the one above to just under it", () => {
    const { tops } = layoutMargin(
      [block(0, 1000)],
      [
        { want: 40, height: 120, block: 0 },
        { want: 60, height: 50, block: 0 },
        { want: 70, height: 50, block: 0 },
      ],
    );
    expect(tops).toEqual([40, 176, 242]);
  });

  it("keeps reading order even when a later row sits higher", () => {
    const { tops } = layoutMargin(
      [block(0, 1000)],
      [
        { want: 300, height: 40, block: 0 },
        { want: 100, height: 40, block: 0 },
      ],
    );
    expect(tops).toEqual([300, 356]);
  });

  it("lets notes run on past their block while nothing below needs the room", () => {
    const { tops, pads } = layoutMargin(
      [block(0, 100), block(120, 300), block(320, 600)],
      [
        { want: 20, height: 150, block: 0 },
        { want: 400, height: 40, block: 2 },
      ],
    );
    expect(tops).toEqual([20, 400]);
    expect(pads).toEqual([0, 0, 0]);
  });

  it("grows the block before a note just enough for the note to stay level with its row", () => {
    const { tops, pads } = layoutMargin(
      [block(0, 100), block(120, 300)],
      [
        { want: 20, height: 150, block: 0 },
        { want: 140, height: 40, block: 1 },
      ],
    );
    // The first note ends at 170, so the second wants 186; its block, and its row, move 46px.
    expect(pads).toEqual([46, 0]);
    expect(tops).toEqual([20, 186]);
  });

  it("never grows the commit's opening: the next note goes under the one above instead", () => {
    const { tops, pads } = layoutMargin(
      [opening(0, 30), block(50, 300)],
      [
        { want: 0, height: 150, block: 0 },
        { want: 60, height: 40, block: 1 },
      ],
    );
    expect(pads).toEqual([0, 0]);
    expect(tops).toEqual([0, 166]);
  });

  it("lets the last note run on beside the chapter's end, and adds room only past it", () => {
    const beside = layoutMargin([block(0, 100)], [{ want: 60, height: 90, block: 0 }], [], 160);
    expect(beside.tail).toBe(0);
    expect(beside.pads).toEqual([0]);
    const past = layoutMargin([block(0, 100)], [{ want: 60, height: 150, block: 0 }], [], 160);
    expect(past.tail).toBe(50);
    expect(past.pads).toEqual([0]);
  });

  it("places a note no block holds by where its row is", () => {
    const { tops, tail } = layoutMargin(
      [block(0, 100)],
      [
        { want: 500, height: 20, block: null },
        { want: 10, height: 200, block: 0 },
      ],
    );
    expect(tops).toEqual([500, 10]);
    expect(tail).toBe(420);
  });

  it("returns nothing for nothing", () => {
    expect(layoutMargin([], [])).toEqual({ tops: [], inline: [], pads: [], tail: 0 });
  });
});

describe("layoutMargin with something that spans the margin", () => {
  it("starts a note whose row comes after it below its bottom edge", () => {
    const { tops, inline } = layoutMargin(
      [block(0, 1000)],
      [
        { want: 20, height: 40, block: 0 },
        { want: 300, height: 40, block: 0 },
      ],
      [{ top: 100, bottom: 300, block: 0 }],
    );
    expect(tops).toEqual([20, 300]);
    expect(inline).toEqual([false, false]);
  });

  it("sets a note that would run into it in line, and moves nothing for it", () => {
    const { tops, inline, pads } = layoutMargin(
      [block(0, 1000)],
      [
        { want: 40, height: 120, block: 0 },
        { want: 300, height: 40, block: 0 },
      ],
      [{ top: 100, bottom: 300, block: 0 }],
    );
    expect(inline).toEqual([true, false]);
    expect(tops[1]).toBe(300);
    expect(pads).toEqual([0]);
  });

  it("keeps in the margin the notes that fit before it, and sets in line only those that don't", () => {
    const { tops, inline } = layoutMargin(
      [block(0, 1000)],
      [
        { want: 10, height: 60, block: 0 },
        { want: 10, height: 60, block: 0 },
      ],
      [{ top: 100, bottom: 200, block: 0 }],
    );
    expect(inline).toEqual([false, true]);
    expect(tops[0]).toBe(10);
  });

  it("keeps a note anchored below it out of it even when that note comes first in reading order", () => {
    // A hunk's narration is about the hunk's caption, under a drawing set above the hunk.
    const { tops, inline } = layoutMargin(
      [block(0, 1000)],
      [
        { want: 320, height: 40, block: 0 },
        { want: 400, height: 40, block: 0 },
      ],
      [{ top: 100, bottom: 300, block: 0 }],
    );
    expect(inline).toEqual([false, false]);
    expect(tops).toEqual([320, 400]);
  });

  it("sets a note from an earlier block in line when it would reach into the next one's drawing", () => {
    const { tops, inline } = layoutMargin(
      [block(0, 100), block(120, 400)],
      [
        { want: 20, height: 150, block: 0 },
        { want: 250, height: 40, block: 1 },
      ],
      [{ top: 130, bottom: 200, block: 1 }],
    );
    expect(inline).toEqual([true, false]);
    expect(tops[1]).toBe(250);
  });
});

describe("unpadded", () => {
  const blocks = [
    { bottom: 200, pad: 50 },
    { bottom: 600, pad: 30 },
  ];
  it("leaves a y above every added room alone", () => {
    expect(unpadded(120, blocks)).toBe(120);
  });
  it("takes away the room of each block that ends above the y", () => {
    expect(unpadded(250, blocks)).toBe(200);
    expect(unpadded(700, blocks)).toBe(620);
  });
});
