import { describe, expect, it } from "vitest";
import { layoutMargin, unpadded } from "./margin.ts";

describe("layoutMargin", () => {
  it("sets each note level with its row when there is room", () => {
    const { tops, pads } = layoutMargin(
      [{ top: 0, bottom: 400 }],
      [
        { want: 40, height: 60, block: 0 },
        { want: 200, height: 60, block: 0 },
      ],
    );
    expect(tops).toEqual([40, 200]);
    expect(pads).toEqual([0]);
  });

  it("moves a note that would overlap the one above to just under it", () => {
    const { tops } = layoutMargin(
      [{ top: 0, bottom: 1000 }],
      [
        { want: 40, height: 120, block: 0 },
        { want: 60, height: 50, block: 0 },
        { want: 70, height: 50, block: 0 },
      ],
    );
    expect(tops).toEqual([40, 168, 226]);
  });

  it("keeps reading order even when a later row sits higher", () => {
    const { tops } = layoutMargin(
      [{ top: 0, bottom: 1000 }],
      [
        { want: 300, height: 40, block: 0 },
        { want: 100, height: 40, block: 0 },
      ],
    );
    expect(tops).toEqual([300, 348]);
  });

  it("lets notes run on past their block while nothing below needs the room", () => {
    const { tops, pads } = layoutMargin(
      [
        { top: 0, bottom: 100 },
        { top: 120, bottom: 300 },
        { top: 320, bottom: 600 },
      ],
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
      [
        { top: 0, bottom: 100 },
        { top: 120, bottom: 300 },
      ],
      [
        { want: 20, height: 150, block: 0 },
        { want: 140, height: 40, block: 1 },
      ],
    );
    // The first note ends at 170, so the second wants 178; its block, and its row, move 38px.
    expect(pads).toEqual([38, 0]);
    expect(tops).toEqual([20, 178]);
  });

  it("grows the last block so no note runs out of the commit", () => {
    const { pads } = layoutMargin(
      [
        { top: 0, bottom: 100 },
        { top: 120, bottom: 300 },
      ],
      [{ want: 200, height: 160, block: 1 }],
    );
    expect(pads).toEqual([0, 60]);
  });

  it("adds no room under a block without notes", () => {
    const { pads } = layoutMargin(
      [
        { top: 0, bottom: 50 },
        { top: 60, bottom: 100 },
      ],
      [{ want: 70, height: 10, block: 1 }],
    );
    expect(pads).toEqual([0, 0]);
  });

  it("places a note no block holds by where its row is", () => {
    const { tops, pads } = layoutMargin(
      [{ top: 0, bottom: 100 }],
      [
        { want: 500, height: 20, block: null },
        { want: 10, height: 200, block: 0 },
      ],
    );
    expect(pads).toEqual([110]);
    expect(tops).toEqual([610, 10]);
  });

  it("returns nothing for nothing", () => {
    expect(layoutMargin([], [])).toEqual({ tops: [], pads: [] });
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
