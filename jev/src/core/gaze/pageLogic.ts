// The overlay page's decisions, kept out of the DOM code so they can be tested: what to highlight
// each frame, when the face counts as gone, the calibration payload, and mic batching. Browser-safe:
// no node or electron imports (type-only imports are erased).
import type { Calibration } from "./calibration";
import { CALIBRATION_VERSION } from "./calibrationVersion";
import type { DesktopIcon } from "./icons";
import { applyOffset, nearestIcon, predict, smooth, SMOOTH, type HeadFit, type Point } from "./pointer";
import type { HighlightPayload } from "./protocol";

/** No face for this long: the ring hides, the pill says so, and main is told nothing is highlighted. */
export const NO_FACE_MS = 1000;
/** Mic audio goes to main in batches this long: few enough messages, short enough that "open" is heard promptly. */
export const AUDIO_BATCH_MS = 100;

/** What a blocked URI that is not a URL ("inline", "eval", ...) is reported as. */
const UNPARSEABLE_HOST = "(unparseable)";

/** The host of a URL the page's CSP blocked, for the `network_blocked` log line: never the path or query. */
export function blockedHost(uri: string): string {
  try {
    return new URL(uri).host;
  } catch {
    return UNPARSEABLE_HOST;
  }
}

/** The `gaze:calibrated` payload: the fit plus the window size it was made on. */
export function calibrationFor(fit: HeadFit, screen: { w: number; h: number }): Calibration {
  return { version: CALIBRATION_VERSION, fit, screen: { width: screen.w, height: screen.h } };
}

/** Collects the capture worklet's small blocks into fixed-size batches; a remainder waits for the next block. */
export class AudioBatcher {
  private batch: Float32Array;
  private filled = 0;

  constructor(private readonly size: number) {
    this.batch = new Float32Array(size);
  }

  /** The batches this block completed (usually none or one). */
  push(block: Float32Array): Float32Array[] {
    const done: Float32Array[] = [];
    let read = 0;
    while (read < block.length) {
      const take = Math.min(this.size - this.filled, block.length - read);
      this.batch.set(block.subarray(read, read + take), this.filled);
      this.filled += take;
      read += take;
      if (this.filled === this.size) {
        done.push(this.batch);
        this.batch = new Float32Array(this.size);
        this.filled = 0;
      }
    }
    return done;
  }
}

export interface LiveFrame {
  /** The icon to draw the ring around, or null for no ring. */
  ring: DesktopIcon | null;
  /** No face for NO_FACE_MS: the pill says so. */
  noFace: boolean;
  /** `gaze:highlight` to send this frame; null when the highlight has not changed. */
  send: HighlightPayload | null;
}

/**
 * The live pointer after re-centre: head angles → fit → minus the re-centre offset → smoothed →
 * nearest icon. A face lost for less than NO_FACE_MS keeps the last highlight (a blink or a turn
 * should not flicker it); nothing is sent until there is a face, or none for NO_FACE_MS.
 */
export class LivePointer {
  private smoothed: Point | null = null;
  private ring: DesktopIcon | null = null;
  private lastFaceAt: number;
  /** undefined: nothing sent yet, so the first decided value always goes out. */
  private sent: string | null | undefined = undefined;

  constructor(
    private readonly fit: HeadFit,
    private readonly offset: Point,
    start: number,
  ) {
    this.lastFaceAt = start;
  }

  frame(now: number, head: [number, number] | null, icons: DesktopIcon[]): LiveFrame {
    let noFace = false;
    if (head) {
      this.lastFaceAt = now;
      this.smoothed = smooth(this.smoothed, applyOffset(predict(this.fit, head), this.offset), SMOOTH);
      this.ring = icons[nearestIcon(icons, this.smoothed)] ?? null;
    } else if (now - this.lastFaceAt >= NO_FACE_MS) {
      noFace = true;
      this.ring = null;
    } else {
      return { ring: this.ring, noFace, send: null };
    }
    const path = this.ring?.path ?? null;
    if (path === this.sent) return { ring: this.ring, noFace, send: null };
    this.sent = path;
    return { ring: this.ring, noFace, send: { path } };
  }
}
