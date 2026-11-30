// Snapping: the pointer goes to the clickable item nearest the gaze point, so small targets are easy to hit.
// Pure; the items come from the pointer helper's UI Automation lookups. Browser-safe.
import { centre, type Rect } from "../screen/displays";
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

const within = (inner: Rect, outer: Rect): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

const area = (r: Rect): number => r.w * r.h;

/** Closer wins; when both contain the point, the smaller one (the button inside a list item) wins. */
function better(a: Candidate, b: Candidate): boolean {
  return a.distance < b.distance || (a.distance === b.distance && area(a.item.rect) < area(b.item.rect));
}

/**
 * The item to snap to, or null for none within `radius`. `current` (the last snapped item) is kept until
 * another is closer by the `hysteresis` fraction, so the pointer doesn't flicker between neighbours. It is
 * matched by rectangle, since every lookup returns new objects, and dropped once a lookup no longer has it.
 * `holdPx` also keeps it until the point is that far outside it. Nested items (both containing the point) always go to the smaller one.
 */
export function snapTarget(items: readonly Clickable[], p: Point, current: Clickable | null, radius: number, hysteresis: number, holdPx = 0): Clickable | null {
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
  // Head noise puts the gaze point inside a neighbour (distance 0) without the user moving on, and a fraction of the distance cannot
  // stop that: the current item is also held until the point is `holdPx` clear of it.
  if (kept.distance <= holdPx) return kept.item;
  return best.distance < kept.distance * (1 - hysteresis) ? best.item : kept.item;
}

/** Where the pointer goes: the snapped item's centre, or the gaze point itself. */
export function pointerTarget(snapped: Clickable | null, p: Point): Point {
  return snapped ? centre(snapped.rect) : p;
}

/**
 * Steadies the snap against head noise: another item takes over from the current one only after it has been the choice on every
 * frame for `dwellMs`. A current item the lookup no longer has is replaced at once. Holds only the challenger; the caller keeps `current`.
 */
export class SnapDwell {
  private challenger: { rect: Rect; since: number } | null = null;

  reset(): void {
    this.challenger = null;
  }

  choose(items: readonly Clickable[], p: Point, current: Clickable | null, now: number, radius: number, hysteresis: number, holdPx: number, dwellMs: number): Clickable | null {
    const proposal = snapTarget(items, p, current, radius, hysteresis, holdPx);
    const stillThere = current !== null && items.some((i) => sameRect(i.rect, current.rect) && distanceToRect(p, i.rect) <= radius);
    if (!current || !proposal || !stillThere || sameRect(proposal.rect, current.rect)) {
      this.challenger = null;
      return proposal;
    }
    // Narrowing from a container to the item inside it is the point of snapping to the smaller one: no wait.
    if (within(proposal.rect, current.rect)) {
      this.challenger = null;
      return proposal;
    }
    if (!this.challenger || !sameRect(this.challenger.rect, proposal.rect)) this.challenger = { rect: proposal.rect, since: now };
    if (now - this.challenger.since < dwellMs) return current;
    this.challenger = null;
    return proposal;
  }
}
