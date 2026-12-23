/**
 * Messages between voice control's overlay pages and main: every display's page draws what main sends it.
 *
 * Browser-safe (no node or electron imports), so the page bundle may use the validators too.
 */
import type { Rect } from "../screen/displays";

/** Far beyond any real virtual desktop: a rectangle past this is malformed. */
const MAX_COORD = 1_000_000;
/** A pill line is a short sentence (it can quote what was heard); anything longer is cut by the sender, so refuse it. */
export const MAX_PILL_CHARS = 200;
/**
 * A long pill (the PC agent's answer, or the exact thing it asks to confirm) wraps instead of being cut: about three
 * lines at the pill's widest (900 px of 17 px Segoe UI holds roughly 100 characters a line).
 */
export const MAX_LONG_PILL_CHARS = 300;
/** A screen number or a short word ("Screen 2"). */
export const MAX_BANNER_CHARS = 40;
/** Numbering stops at 99 (the executor numbers at most this many things); more would bury the screen in labels. */
export const MAX_BADGES = 99;
const MAX_BADGE_NUMBER = 999;
/** A cue lasts well under a second; this only stops a runaway animation length. */
const MAX_CUE_MS = 10_000;

export type PillTone = "idle" | "info" | "doing" | "ok" | "warn";
export const PILL_TONES: readonly PillTone[] = ["idle", "info", "doing", "ok", "warn"];

export interface BadgeDraw {
  n: number;
  rect: Rect;
}

/** One overlay's whole picture, in its own window px; null hides that part. */
export interface ControlDrawPayload {
  /** `long`: wraps over a few lines up to MAX_LONG_PILL_CHARS instead of being cut to one (left out otherwise). */
  pill: { text: string; tone: PillTone; long?: true } | null;
  /** The "clicking..." cue: `id` changes with each new cue, so the page restarts its fill only then. */
  cue: { rect: Rect; ms: number; id: number } | null;
  badges: BadgeDraw[];
  /** A large word in the middle of the screen (the screen's number at start). */
  banner: string | null;
}

/** main -> page. */
export interface ControlMainToPage {
  "control:draw": ControlDrawPayload;
}

export type ControlEmptyPayload = Record<string, never>;

/** page -> main. */
export interface ControlPageToMain {
  /** The page has loaded and is listening. */
  "control:ready": ControlEmptyPayload;
}

/** `window.voiceControl` in the page: one function per message, nothing on an arbitrary channel. */
export interface ControlBridge {
  ready(): void;
  onDraw(callback: (payload: ControlDrawPayload) => void): void;
}

const record = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const coordinate = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;

function parseRect(raw: unknown): Rect | null {
  const r = record(raw);
  if (!r || !coordinate(r.x) || !coordinate(r.y) || !coordinate(r.w) || !coordinate(r.h) || r.w < 0 || r.h < 0) return null;
  return { x: r.x, y: r.y, w: r.w, h: r.h };
}

// ---------- main -> page ----------

function parsePill(raw: unknown): ControlDrawPayload["pill"] | undefined {
  if (raw === null) return null;
  const r = record(raw);
  if (!r || typeof r.text !== "string" || typeof r.tone !== "string") return undefined;
  if (r.long !== undefined && r.long !== true) return undefined;
  const long = r.long === true;
  if (r.text.length > (long ? MAX_LONG_PILL_CHARS : MAX_PILL_CHARS)) return undefined;
  if (!PILL_TONES.includes(r.tone as PillTone)) return undefined;
  return { text: r.text, tone: r.tone as PillTone, ...(long ? { long: true as const } : {}) };
}

function parseCue(raw: unknown): ControlDrawPayload["cue"] | undefined {
  if (raw === null) return null;
  const r = record(raw);
  const rect = parseRect(r?.rect);
  if (!r || !rect || typeof r.ms !== "number" || !Number.isFinite(r.ms) || r.ms < 0 || r.ms > MAX_CUE_MS) return undefined;
  if (typeof r.id !== "number" || !Number.isSafeInteger(r.id)) return undefined;
  return { rect, ms: r.ms, id: r.id };
}

function parseBadges(raw: unknown): BadgeDraw[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_BADGES) return null;
  const out: BadgeDraw[] = [];
  for (const item of raw) {
    const r = record(item);
    const rect = parseRect(r?.rect);
    if (!r || !rect || typeof r.n !== "number" || !Number.isInteger(r.n) || r.n < 1 || r.n > MAX_BADGE_NUMBER) return null;
    out.push({ n: r.n, rect });
  }
  return out;
}

/** `control:draw`: the whole picture or nothing, so one bad field never leaves a half-drawn screen. */
export function parseControlDraw(raw: unknown): ControlDrawPayload | null {
  const r = record(raw);
  if (!r) return null;
  const pill = parsePill(r.pill);
  const cue = parseCue(r.cue);
  const badges = parseBadges(r.badges);
  const banner = r.banner;
  if (pill === undefined || cue === undefined || badges === null) return null;
  if (!(banner === null || (typeof banner === "string" && banner.length <= MAX_BANNER_CHARS))) return null;
  return { pill, cue, badges, banner };
}
