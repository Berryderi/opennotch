import { describe, expect, it } from "vitest";
import { centre, clampToLayout, contains, displayAt, layoutFrom, primaryOf, rectToLocal, roundPoint, sameRects, toLocal, type DisplayLike, type LayoutDisplay, type Rectangle } from "../src/core/screen/displays";

/** This PC (2026-09-29): the secondary monitor sits left of the primary and 3 px lower, both 1920×1080 at 100 %. */
const THIS_PC: DisplayLike[] = [
  { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
  { id: 1, bounds: { x: -1920, y: 3, width: 1920, height: 1080 }, scaleFactor: 1 },
];
const identity = (r: Rectangle): Rectangle => r;
const layout = layoutFrom(THIS_PC, 2, identity);

describe("layoutFrom", () => {
  it("orders displays left to right and marks the primary", () => {
    expect(layout.map((d) => [d.id, d.primary])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(layout[0]!.phys).toEqual({ x: -1920, y: 3, w: 1920, h: 1080 });
    expect(primaryOf(layout).id).toBe(2);
  });

  it("takes physical rectangles from the converter (a 150 % display left of the primary)", () => {
    const scaled = layoutFrom(
      [
        { id: 1, bounds: { x: -1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 },
        { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
      ],
      2,
      (r) => (r.x < 0 ? { x: -1920, y: 0, width: 1920, height: 1080 } : r),
    );
    expect(scaled[0]).toMatchObject({ id: 1, phys: { x: -1920, y: 0, w: 1920, h: 1080 }, dip: { x: -1280, y: 0, width: 1280, height: 720 }, scale: 1.5 });
  });
});

describe("displayAt and contains", () => {
  it("finds the display under a point, negative coordinates included", () => {
    expect(displayAt(layout, { x: -1, y: 500 })?.id).toBe(1);
    expect(displayAt(layout, { x: 0, y: 500 })?.id).toBe(2);
    expect(displayAt(layout, { x: -1920, y: 3 })?.id).toBe(1);
  });

  it("treats the right and bottom edges as outside (half-open)", () => {
    expect(contains({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 5 })).toBe(false);
    expect(contains({ x: 0, y: 0, w: 10, h: 10 }, { x: 9, y: 9 })).toBe(true);
  });

  it("finds no display in the 3 px gap above the secondary", () => {
    expect(displayAt(layout, { x: -100, y: 1 })).toBeNull();
  });
});

describe("clampToLayout", () => {
  it("leaves a point on a display alone", () => {
    expect(clampToLayout(layout, { x: -500, y: 600 })).toEqual({ x: -500, y: 600 });
  });
  it("moves a point in the gap above the secondary onto its top row", () => {
    expect(clampToLayout(layout, { x: -100, y: 1 })).toEqual({ x: -100, y: 3 });
  });
  it("pulls a point past the right edge back to the last pixel", () => {
    expect(clampToLayout(layout, { x: 5000, y: 500 })).toEqual({ x: 1919, y: 500 });
  });
  it("pulls a point past the far left onto the secondary's corner", () => {
    expect(clampToLayout(layout, { x: -3000, y: -50 })).toEqual({ x: -1920, y: 3 });
  });
  it("pulls a point below both displays onto the nearer bottom row", () => {
    expect(clampToLayout(layout, { x: -10, y: 2000 })).toEqual({ x: -10, y: 1082 });
  });
});

describe("toLocal and rectToLocal", () => {
  it("converts to the secondary overlay's window px", () => {
    const secondary = layout[0]!;
    expect(toLocal(secondary, { x: -1920, y: 3 })).toEqual({ x: 0, y: 0 });
    expect(rectToLocal(secondary, { x: -1000, y: 103, w: 24, h: 24 })).toEqual({ x: 920, y: 100, w: 24, h: 24 });
  });

  it("divides by the display's scale", () => {
    const d: LayoutDisplay = { id: 1, primary: false, phys: { x: -1920, y: 0, w: 1920, h: 1080 }, dip: { x: -1280, y: 0, width: 1280, height: 720 }, scale: 1.5 };
    expect(rectToLocal(d, { x: -1620, y: 150, w: 36, h: 36 })).toEqual({ x: 200, y: 100, w: 24, h: 24 });
  });
});

describe("small helpers", () => {
  it("centre, roundPoint and sameRects", () => {
    expect(centre({ x: -24, y: 0, w: 24, h: 10 })).toEqual({ x: -12, y: 5 });
    expect(roundPoint({ x: -0.6, y: 1.5 })).toEqual({ x: -1, y: 2 });
    expect(sameRects([{ x: 1, y: 2, w: 3, h: 4 }], [{ x: 1, y: 2, w: 3, h: 4 }])).toBe(true);
    expect(sameRects([{ x: 1, y: 2, w: 3, h: 4 }], [{ x: 1, y: 2, w: 3, h: 5 }])).toBe(false);
    expect(sameRects([], [{ x: 1, y: 2, w: 3, h: 4 }])).toBe(false);
  });
});
