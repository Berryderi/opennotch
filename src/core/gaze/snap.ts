// Snapping: the pointer goes to the clickable item nearest the gaze point, so small targets are easy to hit.
// Pure; the items come from the pointer helper's UI Automation lookups. Browser-safe.
import { centre, type Rect } from "./displays";
import type { Point } from "./pointer";

/** One item the helper found: its UI Automation control type (e.g. "Button") and its rectangle. Nothing else is ever sent. */
export interface Clickable {
  type: string;
  rect: Rect;
}

interface Candidate {
  item: Clickable;
  distance: number;
}

/** 0 inside or on the edge; otherwise the shortest distance to the rectangle. */
export function distanceToRect(p: Point, r: Rect): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h));
  return Math.hypot(dx, dy);
}

export function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

const area = (r: Rect): number => r.w * r.h;

/** Closer wins; when both contain the point, the smaller one (the button inside a list item) wins. */
function better(a: Candidate, b: Candidate): boolean {
  return a.distance < b.distance || (a.distance === b.distance && area(a.item.rect) < area(b.item.rect));
}

/**
 * The item to snap to, or null for none within `radius`. `current` (the last snapped item) is kept until
 * another is closer by the `hysteresis` fraction, so the pointer doesn't flicker between neighbours. It is
 * matched by rectangle, since every lookup returns new objects, and dropped once a lookup no longer has it.
 * Nested items (both containing the point) always go to the smaller one.
 */
export function snapTarget(items: readonly Clickable[], p: Point, current: Clickable | null, radius: number, hysteresis: number): Clickable | null {
  let best: Candidate | null = null;
  let kept: Candidate | null = null;
  for (const item of items) {
    const distance = distanceToRect(p, item.rect);
    if (distance > radius) continue;
    const candidate = { item, distance };
    if (!best || better(candidate, best)) best = candidate;
    if (current && sameRect(item.rect, current.rect)) kept = candidate;
  }
  if (!best) return null;
  if (!kept || best === kept) return best.item;
  if (best.distance === 0 && kept.distance === 0) return best.item;
  return best.distance < kept.distance * (1 - hysteresis) ? best.item : kept.item;
}

/** Where the pointer goes: the snapped item's centre, or the gaze point itself. */
export function pointerTarget(snapped: Clickable | null, p: Point): Point {
  return snapped ? centre(snapped.rect) : p;
}
