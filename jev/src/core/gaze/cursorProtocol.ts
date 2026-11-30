/**
 * Messages between gaze cursor mode's overlay pages (src/gaze/page/cursor.ts) and main. On the primary display
 * the page is the "tracker" (camera, MediaPipe, microphone); on every display it draws what main sends. Main
 * validates every page → main payload before acting on it.
 *
 * The page bundle must import from this file with `import type` only: the validators pull in calibration.ts,
 * which uses node:fs.
 */
import { isValidFit } from "./calibration";
import type { Rect } from "../screen/displays";
import type { HeadFit, Point } from "./pointer";
import type { BlockedPayload, CalibrateFailedPayload, EmptyPayload, GazeErrorPayload, RecentredPayload } from "./protocol";

/** Far beyond any real virtual desktop: a point past this is malformed. */
const MAX_COORD = 1_000_000;

export type OverlayRole = "tracker" | "draw";

export interface CursorInitPayload {
  /** The saved fit for these displays, or null (calibration comes next). */
  calibration: HeadFit | null;
  /** Open the microphone for the keyword spotter. */
  mic: boolean;
}
export interface CalibratePayload {
  /** Where each dot goes, in physical px, in order. */
  dots: Point[];
}
export interface RecentrePayload {
  centre: Point;
}
/** One overlay's whole picture, in its own window px; null hides that part. */
export interface DrawPayload {
  ring: Rect | null;
  /** The "clicking…" cue: `id` changes with each new cue, so the page restarts its fill only then. */
  cue: { rect: Rect; ms: number; id: number } | null;
  dot: Point | null;
  pill: string | null;
}

/** main → page. The tracker gets all four; a draw overlay gets only cursor:draw. */
export interface CursorMainToPage {
  "cursor:init": CursorInitPayload;
  "cursor:calibrate": CalibratePayload;
  "cursor:recentre": RecentrePayload;
  "cursor:draw": DrawPayload;
}

export interface PointPayload {
  at: Point | null;
}
export interface CursorCalibratedPayload {
  fit: HeadFit;
}

/** page → main. A draw overlay sends only cursor:ready. */
export interface CursorPageToMain {
  /** Draw overlay: loaded. Tracker: the camera and MediaPipe are running. */
  "cursor:ready": EmptyPayload;
  "cursor:error": GazeErrorPayload;
  "cursor:calibrated": CursorCalibratedPayload;
  "cursor:calibrate-failed": CalibrateFailedPayload;
  "cursor:recentred": RecentredPayload;
  /** Calibration and re-centre: the dot to show now (physical px), or null for none. Main draws it on its display. */
  "cursor:dot": PointPayload;
  /** Each frame with a face: the smoothed head point (physical px on the virtual desktop); null once after NO_FACE_MS without one. */
  "cursor:point": PointPayload;
  /** Microphone at SAMPLE_RATE, batched ~100 ms. */
  "cursor:audio": Float32Array;
}

/** `window.gazeCursor` in the page (src/gaze/cursorPreload.ts): one function per message, nothing on an arbitrary channel. */
export interface CursorBridge {
  ready(): void;
  error(payload: GazeErrorPayload): void;
  calibrated(payload: CursorCalibratedPayload): void;
  calibrateFailed(payload: CalibrateFailedPayload): void;
  recentred(payload: RecentredPayload): void;
  dot(payload: PointPayload): void;
  point(payload: PointPayload): void;
  audio(samples: Float32Array): void;
  /** A request the page's CSP stopped (MediaPipe's metrics POST), for the log. */
  blocked(payload: BlockedPayload): void;
  onInit(callback: (payload: CursorInitPayload) => void): void;
  onCalibrate(callback: (payload: CalibratePayload) => void): void;
  onRecentre(callback: (payload: RecentrePayload) => void): void;
  onDraw(callback: (payload: DrawPayload) => void): void;
}

const coordinate = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;

/** `cursor:point` and `cursor:dot`: a finite point, or null. */
export function parsePoint(raw: unknown): PointPayload | null {
  if (typeof raw !== "object" || raw === null) return null;
  const at = (raw as Record<string, unknown>).at;
  if (at === null) return { at: null };
  if (typeof at !== "object") return null;
  const p = at as Record<string, unknown>;
  if (!coordinate(p.x) || !coordinate(p.y)) return null;
  return { at: { x: p.x, y: p.y } };
}

/** `cursor:calibrated`: a well-formed fit, rebuilt number by number. */
export function parseCursorCalibrated(raw: unknown): CursorCalibratedPayload | null {
  if (typeof raw !== "object" || raw === null) return null;
  const fit = (raw as Record<string, unknown>).fit;
  if (!isValidFit(fit)) return null;
  return { fit: { mean: [...fit.mean], std: [...fit.std], wx: [...fit.wx], wy: [...fit.wy] } };
}
