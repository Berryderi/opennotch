import { describe, expect, it } from "vitest";
import { distanceToRect, pointerTarget, sameRect, SnapDwell, snapTarget, type Clickable } from "../src/core/gaze/snap";

const R = 76;
const H = 0.2;
const item = (x: number, y: number, w = 24, h = 24, type = "Button"): Clickable => ({ type, rect: { x, y, w, h } });

describe("distanceToRect", () => {
  it("is 0 inside and on the edge, and the shortest distance outside", () => {
    expect(distanceToRect({ x: 5, y: 5 }, { x: 0, y: 0, w: 10, h: 10 })).toBe(0);
    expect(distanceToRect({ x: 10, y: 10 }, { x: 0, y: 0, w: 10, h: 10 })).toBe(0);
    expect(distanceToRect({ x: 13, y: 14 }, { x: 0, y: 0, w: 10, h: 10 })).toBe(5);
    expect(distanceToRect({ x: -1930, y: 5 }, { x: -1920, y: 0, w: 10, h: 10 })).toBe(10);
  });
});

describe("snapTarget", () => {
  it("snaps to nothing when every item is farther than the radius", () => {
    expect(snapTarget([item(200, 200)], { x: 0, y: 0 }, null, R, H)).toBeNull();
    expect(snapTarget([], { x: 0, y: 0 }, null, R, H)).toBeNull();
  });

  it("picks the nearest item within the radius", () => {
    const far = item(40, 0);
    const near = item(-20, 0, 10, 10);
    expect(snapTarget([far, near], { x: 0, y: 5 }, null, R, H)).toBe(near);
  });

  it("prefers the smaller of two items that both contain the point (a button inside a list item)", () => {
    const row = item(0, 0, 300, 40, "ListItem");
    const button = item(250, 8, 24, 24);
    expect(snapTarget([row, button], { x: 260, y: 20 }, null, R, H)).toBe(button);
    expect(snapTarget([button, row], { x: 260, y: 20 }, null, R, H)).toBe(button);
  });

  it("moves from a list item onto a button inside it with no hysteresis", () => {
    const row = item(0, 0, 300, 40, "ListItem");
    const button = item(250, 8, 24, 24);
    expect(snapTarget([row, button], { x: 260, y: 20 }, row, R, H)).toBe(button);
  });

  it("keeps the current item until another is 20 % closer", () => {
    const current = item(30, -5, 10, 10); // 30 px right of the point
    const slightlyCloser = item(-35, -5, 10, 10); // right edge at -25: 25 px, not below 30 × 0.8 = 24
    const muchCloser = item(-33, -5, 10, 10); // right edge at -23: 23 px
    expect(snapTarget([current, slightlyCloser], { x: 0, y: 0 }, current, R, H)).toBe(current);
    expect(snapTarget([current, muchCloser], { x: 0, y: 0 }, current, R, H)).toBe(muchCloser);
  });

  it("matches the current item by its rectangle, since each lookup brings new objects", () => {
    const current = item(30, -5, 10, 10);
    const again = item(30, -5, 10, 10);
    const slightlyCloser = item(-35, -5, 10, 10);
    expect(snapTarget([again, slightlyCloser], { x: 0, y: 0 }, current, R, H)).toBe(again);
  });

  it("lets go of the current item when a new lookup no longer has it", () => {
    const current = item(30, -5, 10, 10);
    const other = item(-35, -5, 10, 10);
    expect(snapTarget([other], { x: 0, y: 0 }, current, R, H)).toBe(other);
  });

  it("lets go of the current item once it is farther than the radius", () => {
    const current = item(100, 0, 10, 10);
    expect(snapTarget([current], { x: 0, y: 5 }, current, R, H)).toBeNull();
  });

  it("works on the secondary monitor's negative coordinates", () => {
    const a = item(-1000, 100);
    const b = item(-968, 100);
    expect(snapTarget([a, b], { x: -960, y: 110 }, null, R, H)).toBe(b);
  });
});

describe("pointerTarget and sameRect", () => {
  it("goes to the snapped item's centre, else to the point itself", () => {
    expect(pointerTarget(item(-24, 0, 24, 10), { x: 5, y: 5 })).toEqual({ x: -12, y: 5 });
    expect(pointerTarget(null, { x: 5, y: 6 })).toEqual({ x: 5, y: 6 });
  });
  it("compares rectangles by value", () => {
    expect(sameRect({ x: 1, y: 2, w: 3, h: 4 }, { x: 1, y: 2, w: 3, h: 4 })).toBe(true);
    expect(sameRect({ x: 1, y: 2, w: 3, h: 4 }, { x: 1, y: 2, w: 4, h: 4 })).toBe(false);
  });
});

describe("snapTarget holdPx", () => {
  const a = item(0, 0);
  const b = item(32, 0);
  it("keeps the current item while the point is within holdPx of it, even inside a neighbour", () => {
    expect(snapTarget([a, b], { x: 40, y: 12 }, a, R, H)?.rect).toEqual(b.rect); // no hold: 16 vs 0
    expect(snapTarget([a, b], { x: 40, y: 12 }, a, R, H, 20)?.rect).toEqual(a.rect);
    expect(snapTarget([a, b], { x: 50, y: 12 }, a, R, H, 20)?.rect).toEqual(b.rect); // 26 px outside a
  });
});

describe("SnapDwell", () => {
  const a = item(0, 0);
  const b = item(32, 0);
  const choose = (d: SnapDwell, at: number, current: Clickable | null, x: number): Clickable | null => d.choose([a, b], { x, y: 12 }, current, at, R, H, 0, 200);
  it("moves to another item only after it has been the choice for the dwell time", () => {
    const d = new SnapDwell();
    expect(choose(d, 0, a, 50)?.rect).toEqual(a.rect);
    expect(choose(d, 100, a, 50)?.rect).toEqual(a.rect);
    expect(choose(d, 200, a, 50)?.rect).toEqual(b.rect);
  });
  it("a frame that goes back to the current item restarts the wait", () => {
    const d = new SnapDwell();
    choose(d, 0, a, 50);
    choose(d, 150, a, 10);
    expect(choose(d, 250, a, 50)?.rect).toEqual(a.rect);
    expect(choose(d, 450, a, 50)?.rect).toEqual(b.rect);
  });
  it("replaces an item the lookup no longer has at once, and snaps from nothing at once", () => {
    const d = new SnapDwell();
    expect(d.choose([b], { x: 40, y: 12 }, a, 0, R, H, 0, 200)?.rect).toEqual(b.rect);
    expect(d.choose([a, b], { x: 10, y: 12 }, null, 0, R, H, 0, 200)?.rect).toEqual(a.rect);
  });
  it("narrows from a container to the item inside it at once", () => {
    const row = item(0, 0, 260, 40, "ListItem");
    const inner = item(230, 8);
    expect(new SnapDwell().choose([row, inner], { x: 240, y: 20 }, row, 0, R, H, 0, 200)?.rect).toEqual(inner.rect);
  });
});
