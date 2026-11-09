// The virtual desktop across every display, in physical pixels (what the pointer helper, UI Automation and
// Windows' cursor use), and the conversion to each overlay window's own pixels (Electron DIP).
// Browser-safe: no node or electron imports.
import type { Point } from "./pointer";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Electron's Rectangle shape (window bounds use width/height). */
export interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutDisplay {
  id: number;
  primary: boolean;
  /** Physical px on the virtual desktop (Windows screen coordinates; negative left of or above the primary). */
  phys: Rect;
  /** Electron's DIP bounds: where this display's overlay window goes. */
  dip: Rectangle;
  /** Physical px per DIP. */
  scale: number;
}

export type Layout = readonly LayoutDisplay[];

/** The part of Electron's Display the layout needs. */
export interface DisplayLike {
  id: number;
  bounds: Rectangle;
  scaleFactor: number;
}

/** The last pixel inside a rectangle is this far before its right and bottom edges. */
const LAST_PIXEL = 1;

export const toRect = (r: Rectangle): Rect => ({ x: r.x, y: r.y, w: r.width, h: r.height });

export const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

export const roundPoint = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y) });

/**
 * The layout from Electron's displays. `toPhysical` is `screen.dipToScreenRect(null, bounds)` in the app
 * (Electron's `nativeOrigin` is X11-only). Sorted left to right, then top to bottom, so the same screens
 * always come in the same order.
 */
export function layoutFrom(displays: readonly DisplayLike[], primaryId: number, toPhysical: (dip: Rectangle) => Rectangle): Layout {
  return displays
    .map((d) => ({ id: d.id, primary: d.id === primaryId, phys: toRect(toPhysical(d.bounds)), dip: { ...d.bounds }, scale: d.scaleFactor }))
    .sort((a, b) => a.phys.x - b.phys.x || a.phys.y - b.phys.y);
}

/** Half-open: the right and bottom edges belong to whatever is next. */
export function contains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
}

export function displayAt(layout: Layout, p: Point): LayoutDisplay | null {
  return layout.find((d) => contains(d.phys, p)) ?? null;
}

function clampInto(r: Rect, p: Point): Point {
  return { x: Math.min(Math.max(p.x, r.x), r.x + r.w - LAST_PIXEL), y: Math.min(Math.max(p.y, r.y), r.y + r.h - LAST_PIXEL) };
}

/**
 * A point on some display: unchanged when it already is on one, otherwise the nearest point on any display (the
 * head can point past the screens' edges, or into the gap left by displays that don't line up).
 */
export function clampToLayout(layout: Layout, p: Point): Point {
  if (displayAt(layout, p)) return p;
  let best = p;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const d of layout) {
    const q = clampInto(d.phys, p);
    const distance = Math.hypot(q.x - p.x, q.y - p.y);
    if (distance < bestDistance) {
      best = q;
      bestDistance = distance;
    }
  }
  return best;
}

/** A physical point → px in this display's overlay window. */
export function toLocal(d: LayoutDisplay, p: Point): Point {
  return { x: (p.x - d.phys.x) / d.scale, y: (p.y - d.phys.y) / d.scale };
}

export function rectToLocal(d: LayoutDisplay, r: Rect): Rect {
  const { x, y } = toLocal(d, { x: r.x, y: r.y });
  return { x, y, w: r.w / d.scale, h: r.h / d.scale };
}

/** The primary display; the first one if none is marked (Electron always marks one). Needs a non-empty layout. */
export function primaryOf(layout: Layout): LayoutDisplay {
  return layout.find((d) => d.primary) ?? layout[0]!;
}

export function sameRects(a: readonly Rect[], b: readonly Rect[]): boolean {
  return a.length === b.length && a.every((r, i) => r.x === b[i]!.x && r.y === b[i]!.y && r.w === b[i]!.w && r.h === b[i]!.h);
}
