// The "clicking…" cue: a click waits a moment on an anchor, and moving the pointer off the anchor cancels it.
// Pure; the timing is the state machine's (cursorState.ts). Browser-safe.
import type { Rect } from "../screen/displays";
import type { Point } from "./pointer";
import { distanceToRect } from "./snap";

/** What the cue sits on: the snapped item, or (nothing snapped, or the hand holds the pointer) a `boxPx` square centred on the pointer. */
export function cueAnchor(snapped: Rect | null, pointer: Point, boxPx: number): Rect {
  if (snapped) return snapped;
  return { x: pointer.x - boxPx / 2, y: pointer.y - boxPx / 2, w: boxPx, h: boxPx };
}

/** The cue holds while the point is on its anchor, give or take `marginPx` (a small one for the hand's mouse, CUE_ESCAPE_PX for gaze). */
export function cueHolds(anchor: Rect, pointer: Point, marginPx: number): boolean {
  return distanceToRect(pointer, anchor) <= marginPx;
}
