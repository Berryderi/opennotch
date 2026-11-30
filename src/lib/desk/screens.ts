// Several monitors (Andrei, 2026-11-29: the desktop app "should work on however many monitors the user has"). The
// desktop app lists them, left to right as they sit on the desk; the phone shows one at a time and swipes between them.
// Pure helpers (no imports, erasable TypeScript, so node --test runs them).

export type Screen = { label: string; width: number; height: number };

/** More monitors than this is not a desk: refuse rather than store junk. */
export const MAX_SCREENS = 8;
const MAX_LABEL_CHARS = 40;
const MAX_SIDE_PX = 16_384;

const side = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= MAX_SIDE_PX ? v : null);

/** The host's list as sent ({screens: [...]}), checked: 1..MAX_SCREENS entries with a label and a size, else null. */
export function cleanScreens(body: unknown): Screen[] | null {
  const list = (body as { screens?: unknown } | null)?.screens;
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_SCREENS) return null;
  const out: Screen[] = [];
  for (const raw of list) {
    const s = raw as { label?: unknown; width?: unknown; height?: unknown } | null;
    const label = typeof s?.label === "string" ? s.label.trim().slice(0, MAX_LABEL_CHARS) : "";
    const width = side(s?.width);
    const height = side(s?.height);
    if (!label || width === null || height === null) return null;
    out.push({ label, width, height });
  }
  return out;
}

/** A screen number the phone may ask for: an integer in 0..count-1, else null. */
export function screenIndex(body: unknown, count: number): number | null {
  const i = (body as { index?: unknown } | null)?.index;
  return typeof i === "number" && Number.isInteger(i) && i >= 0 && i < count ? i : null;
}

/** Keeps a chosen screen valid when the list changes (a monitor unplugged): the last one if it fell off the end. */
export function clampScreen(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(Math.max(0, Math.trunc(index)), count - 1);
}

/**
 * A swipe on the phone: the finger moving left (dx < 0) shows the screen to the right, as on a photo gallery. No wrap
 * around: the screens are in their places on the desk. Under `minPx` sideways, or more up/down than sideways, it's
 * not a swipe (it may be a scroll or a pinch): the same screen.
 */
export function swipeTo(current: number, count: number, dx: number, dy: number, minPx = 50): number {
  if (Math.abs(dx) < minPx || Math.abs(dx) < Math.abs(dy) * 1.5) return current;
  return clampScreen(current + (dx < 0 ? 1 : -1), count);
}
