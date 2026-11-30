// look_at_screen's pure rules (more-tools item 12): the size a picture is sent at, and which part of which screen the
// active window covers. The capture itself is Electron's (main.ts); the runner is agentMoreTools.ts.
import type { Rect } from "../screen/displays";
import type { ScreenInfo } from "../control/screens";

/**
 * The long edge a picture is sent at. Claude reads screenshots well at this size, and it holds an image to about
 * 1,600 tokens (width x height / 750) on every model: a 4K screen sent whole would cost about three times that.
 */
export const LOOK_MAX_EDGE = 1568;

/** The size to send a w x h picture at: the long edge at most LOOK_MAX_EDGE, the shape kept, never scaled up. */
export function fitLongEdge(w: number, h: number): { w: number; h: number } {
  const long = Math.max(w, h);
  if (long <= LOOK_MAX_EDGE) return { w, h };
  const scale = LOOK_MAX_EDGE / long;
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/** Whether two rectangles share any area (touching edges is not sharing). */
export function overlaps(a: Rect, b: Rect): boolean {
  return Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) && Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y);
}

/**
 * The screen a window is mostly on, and the part of that screen it covers, relative to the screen's own top left
 * (physical pixels, like the helper's window rectangles). Null when it covers no screen.
 */
export function windowShot(rect: Rect, screens: readonly ScreenInfo[]): { screen: ScreenInfo; crop: Rect } | null {
  let best: { screen: ScreenInfo; crop: Rect; area: number } | null = null;
  for (const screen of screens) {
    const b = screen.bounds;
    const x = Math.max(rect.x, b.x);
    const y = Math.max(rect.y, b.y);
    const w = Math.min(rect.x + rect.w, b.x + b.w) - x;
    const h = Math.min(rect.y + rect.h, b.y + b.h) - y;
    if (w <= 0 || h <= 0) continue;
    if (best === null || w * h > best.area) best = { screen, crop: { x: x - b.x, y: y - b.y, w, h }, area: w * h };
  }
  return best === null ? null : { screen: best.screen, crop: best.crop };
}
