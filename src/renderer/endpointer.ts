/** Loudness is judged over blocks of this length. */
const WINDOW_MS = 20;
/** The quietest window in this much recent audio is taken as the room's noise level. */
const FLOOR_MEMORY_MS = 3000;
/** Assumed noise level before the room has been heard; low, so speech in the first moment still counts. */
const FLOOR_PRIOR = 0.003;
/** Speech is this many times louder than the room (about 10 dB). */
const SPEECH_RATIO = 3;
/** Below this (about −48 dBFS) nothing counts as speech, however quiet the room. */
const MIN_SPEECH_RMS = 0.004;
/** Audio kept from just before speech starts, and just after it ends, so soft first and last sounds survive. */
const PRE_ROLL_MS = 300;
const TAIL_MS = 300;
/** Less speech than this in a phrase is a click or a knock, not a word. */
const MIN_VOICED_MS = 150;
const MS_PER_SECOND = 1000;

export interface EndpointerOptions {
  sampleRate: number;
  /** Quiet for this long ends a phrase. */
  pauseMs: number;
  /** A phrase is cut here even if the speaker has not paused. */
  maxPhraseMs: number;
}

/**
 * Splits microphone audio into phrases at pauses. Fed the audio thread's blocks as they come;
 * hands back a phrase when the speaker has been quiet for `pauseMs`.
 */
export class Endpointer {
  private readonly windowSamples: number;
  private readonly floorWindows: number[];
  private readonly preRollWindows: number;
  private readonly tailWindows: number;
  private partial: number[] = [];
  private recent: Float32Array[] = [];
  private phrase: Float32Array[] | null = null;
  private voicedMs = 0;
  private quietMs = 0;

  constructor(private readonly options: EndpointerOptions) {
    this.windowSamples = Math.round((options.sampleRate * WINDOW_MS) / MS_PER_SECOND);
    this.floorWindows = Array<number>(FLOOR_MEMORY_MS / WINDOW_MS).fill(FLOOR_PRIOR);
    this.preRollWindows = PRE_ROLL_MS / WINDOW_MS;
    this.tailWindows = TAIL_MS / WINDOW_MS;
  }

  /** A phrase that this block completed, or null. */
  push(block: Float32Array): Float32Array | null {
    let finished: Float32Array | null = null;
    for (const sample of block) {
      this.partial.push(sample);
      if (this.partial.length < this.windowSamples) continue;
      const window = Float32Array.from(this.partial);
      this.partial = [];
      finished = this.addWindow(window) ?? finished;
    }
    return finished;
  }

  /** The phrase in progress if it holds speech (listening stopped mid-phrase); resets. */
  flush(): Float32Array | null {
    const phrase = this.phrase;
    const voiced = this.voicedMs;
    if (phrase && this.partial.length > 0) phrase.push(Float32Array.from(this.partial));
    this.reset();
    return phrase && voiced >= MIN_VOICED_MS ? concat(phrase) : null;
  }

  private addWindow(window: Float32Array): Float32Array | null {
    const level = rms(window);
    const floor = Math.min(...this.floorWindows);
    this.floorWindows.shift();
    this.floorWindows.push(level);
    const speaking = level > Math.max(floor * SPEECH_RATIO, MIN_SPEECH_RMS);

    if (!this.phrase) {
      if (!speaking) {
        this.recent.push(window);
        if (this.recent.length > this.preRollWindows) this.recent.shift();
        return null;
      }
      this.phrase = this.recent;
      this.recent = [];
    }
    this.phrase.push(window);
    if (speaking) {
      this.voicedMs += WINDOW_MS;
      this.quietMs = 0;
    } else {
      this.quietMs += WINDOW_MS;
    }

    if (this.quietMs >= this.options.pauseMs) {
      const quietWindows = this.quietMs / WINDOW_MS;
      return this.finish(this.phrase.slice(0, this.phrase.length - quietWindows + this.tailWindows));
    }
    if (this.phrase.length * WINDOW_MS >= this.options.maxPhraseMs) return this.finish(this.phrase);
    return null;
  }

  private finish(windows: Float32Array[]): Float32Array | null {
    const voiced = this.voicedMs;
    this.phrase = null;
    this.voicedMs = 0;
    this.quietMs = 0;
    return voiced >= MIN_VOICED_MS ? concat(windows) : null;
  }

  private reset(): void {
    this.partial = [];
    this.recent = [];
    this.phrase = null;
    this.voicedMs = 0;
    this.quietMs = 0;
  }
}

function rms(samples: Float32Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length);
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
