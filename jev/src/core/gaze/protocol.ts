/**
 * Messages between the gaze overlay page and main. The page is a renderer, so main validates every
 * page → main payload with the parse functions below before acting on it.
 *
 * The page bundle (browser platform) must import from this file with `import type` only: the
 * validators pull in calibration.ts, which uses node:fs and cannot be bundled for the browser.
 */
import type { AimResultPayload } from "./aim";
import { parseCalibration, type Calibration } from "./calibration";
import type { DesktopIcon } from "./icons";
import type { HeadFit, Point } from "./pointer";
import { SAMPLE_RATE } from "../voice";

const MS_PER_SECOND = 1000;
/** The page sends ~100 ms batches; ten times that leaves room for a stalled page, and caps what a misbehaving one can make main copy. */
const MAX_AUDIO_BATCH_MS = 1000;
export const MAX_AUDIO_SAMPLES = (MAX_AUDIO_BATCH_MS / MS_PER_SECOND) * SAMPLE_RATE;
/** The longest DNS name; caps what a misbehaving page can write into the log per line. */
export const MAX_BLOCKED_HOST_LENGTH = 253;

export interface InitPayload {
  /** Window px of the overlay, which covers the primary display. */
  screen: { w: number; h: number };
  calibration: HeadFit | null;
  aimTest: boolean;
}
export interface IconsPayload {
  icons: DesktopIcon[];
}
export type EmptyPayload = Record<string, never>;
export interface PillPayload {
  text: string;
}

/** main → page. Icons may arrive after init: they are read in parallel. */
export interface MainToPage {
  "gaze:init": InitPayload;
  "gaze:icons": IconsPayload;
  /** Run the 5-dot HEAD_CAL calibration now. */
  "gaze:calibrate": EmptyPayload;
  /** Run the 1 s centre-dot re-centre now. */
  "gaze:recentre": EmptyPayload;
  "gaze:pill": PillPayload;
}

export type GazeErrorStage = "camera" | "model" | "mic";
const ERROR_STAGES: readonly string[] = ["camera", "model", "mic"] satisfies GazeErrorStage[];

export interface GazeErrorPayload {
  stage: GazeErrorStage;
  error: string;
}
export interface CalibratedPayload {
  calibration: Calibration;
}
export interface CalibrateFailedPayload {
  error: string;
}
export interface RecentredPayload {
  offset: Point;
}
/** Sent only when it changes; null is no face for ≥1 s, or no icons. */
export interface HighlightPayload {
  path: string | null;
}

/** The host of a request the page's CSP stopped (MediaPipe's metrics POST), so it shows in the log. */
export interface BlockedPayload {
  host: string;
}

/** Aim-test mode only: the page's Esc ("end": gaze off) and C ("recalibrate") keys, which main acts on. */
export type AimCommand = "end" | "recalibrate";
const AIM_COMMANDS: readonly string[] = ["end", "recalibrate"] satisfies AimCommand[];
export interface AimCommandPayload {
  command: AimCommand;
}

/** page → main. */
export interface PageToMain {
  /** Camera and MediaPipe are loaded. */
  "gaze:ready": EmptyPayload;
  "gaze:error": GazeErrorPayload;
  "gaze:calibrated": CalibratedPayload;
  "gaze:calibrate-failed": CalibrateFailedPayload;
  "gaze:recentred": RecentredPayload;
  "gaze:highlight": HighlightPayload;
  /** Microphone at SAMPLE_RATE, batched ~100 ms. */
  "gaze:audio": Float32Array;
  "gaze:blocked": BlockedPayload;
  /** Aim-test mode only: one run's numbers, validated by parseAimResult (aim.ts) and saved by main. */
  "gaze:aim-result": AimResultPayload;
  "gaze:aim-command": AimCommandPayload;
}

/**
 * `window.gaze` in the overlay page (src/gaze/preload.ts): one function per message above, nothing
 * that sends or listens on an arbitrary channel.
 */
export interface GazeBridge {
  ready(): void;
  error(payload: GazeErrorPayload): void;
  calibrated(payload: CalibratedPayload): void;
  calibrateFailed(payload: CalibrateFailedPayload): void;
  recentred(payload: RecentredPayload): void;
  highlight(payload: HighlightPayload): void;
  audio(samples: Float32Array): void;
  blocked(payload: BlockedPayload): void;
  aimResult(payload: AimResultPayload): void;
  aimCommand(payload: AimCommandPayload): void;
  onInit(callback: (payload: InitPayload) => void): void;
  onIcons(callback: (payload: IconsPayload) => void): void;
  onCalibrate(callback: () => void): void;
  onRecentre(callback: () => void): void;
  onPill(callback: (payload: PillPayload) => void): void;
}

function record(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function parseHighlight(raw: unknown): HighlightPayload | null {
  const r = record(raw);
  if (!r || !(typeof r.path === "string" || r.path === null)) return null;
  return { path: r.path };
}

export function parseAudio(raw: unknown): Float32Array | null {
  return raw instanceof Float32Array && raw.length <= MAX_AUDIO_SAMPLES ? raw : null;
}

export function parseRecentred(raw: unknown): RecentredPayload | null {
  const offset = record(record(raw)?.offset);
  if (!offset || !finite(offset.x) || !finite(offset.y)) return null;
  return { offset: { x: offset.x, y: offset.y } };
}

/** Same checks as the saved gaze-calibration.json. */
export function parseCalibrated(raw: unknown): CalibratedPayload | null {
  const calibration = parseCalibration(record(raw)?.calibration);
  return calibration ? { calibration } : null;
}

export function parseGazeError(raw: unknown): GazeErrorPayload | null {
  const r = record(raw);
  if (!r || typeof r.stage !== "string" || !ERROR_STAGES.includes(r.stage) || typeof r.error !== "string") return null;
  return { stage: r.stage as GazeErrorStage, error: r.error };
}

export function parseCalibrateFailed(raw: unknown): CalibrateFailedPayload | null {
  const r = record(raw);
  if (!r || typeof r.error !== "string") return null;
  return { error: r.error };
}

export function parseBlocked(raw: unknown): BlockedPayload | null {
  const r = record(raw);
  if (!r || typeof r.host !== "string" || r.host.length > MAX_BLOCKED_HOST_LENGTH) return null;
  return { host: r.host };
}

export function parseAimCommand(raw: unknown): AimCommandPayload | null {
  const r = record(raw);
  if (!r || typeof r.command !== "string" || !AIM_COMMANDS.includes(r.command)) return null;
  return { command: r.command as AimCommand };
}
