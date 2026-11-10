import { Endpointer } from "../../renderer/endpointer";
import type { Logger } from "../log";
import { SAMPLE_RATE } from "../voice";

/** One spoken phrase, as text. Times are on the `now()` clock the listener was given, in ms. */
export interface Utterance {
  text: string;
  /** When the speech began (not when it was recognised): the head pointer uses it to find where you were looking. */
  startedAt: number;
  /** When the speech ended. */
  endedAt: number;
}

export interface ListenerDeps {
  /** Speech to text for one phrase. May be slow; may fail. */
  transcribe(samples: Float32Array): Promise<string>;
  now(): number;
  onUtterance(utterance: Utterance): void;
  /** Called when loud speech starts and when it stops, for the "speaking" cue. */
  onSpeaking?(speaking: boolean): void;
  log: Logger;
}

export interface ListenerOptions {
  /** Quiet for this long ends a phrase. */
  pauseMs?: number;
  /** A phrase is cut here even if the speaker has not paused. */
  maxPhraseMs?: number;
}

const DEFAULT_PAUSE_MS = 600;
const DEFAULT_MAX_PHRASE_MS = 15_000;
const MS_PER_SECOND = 1000;

// These three mirror the constants inside Endpointer (not exported there). The onset arithmetic below is only as good
// as they are equal; the onset test fails if they drift apart.
const ENDPOINTER_WINDOW_MS = 20;
const ENDPOINTER_PRE_ROLL_MS = 300;
const ENDPOINTER_TAIL_MS = 300;

/**
 * Quiet left either side of the speech handed to the recogniser. The speech model hears nothing in a short phrase
 * that sits in too much silence: on 94 synthetic command phrases it lost 0-2 with 150 ms either side, 0-6 with the
 * endpointer's 300 ms, and 28-41 with 1 s (measured 2026-11-09, docs/superpowers/specs/2026-11-09-voice-control-TODO.md).
 */
const ASR_PAD_MS = 150;

/** Loudness above which a 20 ms stretch counts as someone speaking, for the on-screen cue only. */
const SPEAKING_RMS = 0.01;
/** The cue stays on through the dips between syllables for this long. */
const SPEAKING_HANG_MS = 300;

const WINDOW_SAMPLES = Math.round((SAMPLE_RATE * ENDPOINTER_WINDOW_MS) / MS_PER_SECOND);
const msOf = (samples: number) => (samples / SAMPLE_RATE) * MS_PER_SECOND;
const samplesOf = (ms: number) => Math.round((ms / MS_PER_SECOND) * SAMPLE_RATE);

/**
 * Turns the microphone stream into utterances: finds phrases at pauses, recognises each one off the main path, and
 * hands the text over in speaking order together with when the speech began.
 */
export class UtteranceListener {
  private readonly endpointer: Endpointer;
  private readonly pauseMs: number;
  private readonly maxPhraseMs: number;
  /** Samples fed so far: the position of the stream, which the endpointer's phrase ends are counted in. */
  private fed = 0;
  /** Stream position where the previous phrase was handed over; the endpointer's pre-roll starts empty there. */
  private lastFinish = 0;
  private lastFinishWasCut = false;
  private stopped = false;
  /** Bumped by stop() so work started before it is dropped when it comes back. */
  private generation = 0;
  /** Delivery runs through this so a short phrase recognised quickly never overtakes a long one said first. */
  private delivery: Promise<void> = Promise.resolve();
  private speaking = false;
  private quietSamples = 0;

  constructor(
    private readonly deps: ListenerDeps,
    options: ListenerOptions = {},
  ) {
    this.pauseMs = options.pauseMs ?? DEFAULT_PAUSE_MS;
    this.maxPhraseMs = options.maxPhraseMs ?? DEFAULT_MAX_PHRASE_MS;
    this.endpointer = new Endpointer({ sampleRate: SAMPLE_RATE, pauseMs: this.pauseMs, maxPhraseMs: this.maxPhraseMs });
  }

  /** Audio from the microphone at SAMPLE_RATE, in whatever batch size the page sends. */
  feed(batch: Float32Array): void {
    if (this.stopped || batch.length === 0) return;
    const batchStart = this.fed;
    const batchEnd = batchStart + batch.length;
    const arrivedAt = this.deps.now();
    // Cut the batch at the endpointer's window boundaries, so that a phrase it hands back ended exactly where the
    // chunk ended and we know its position in the stream, not just which batch it came in.
    let offset = 0;
    while (offset < batch.length) {
      const toBoundary = WINDOW_SAMPLES - (this.fed % WINDOW_SAMPLES);
      const chunk = batch.subarray(offset, Math.min(batch.length, offset + toBoundary));
      offset += chunk.length;
      this.fed += chunk.length;
      this.trackSpeaking(chunk);
      const phrase = this.endpointer.push(chunk);
      if (phrase) this.phraseDone(phrase, this.fed, arrivedAt, batchEnd);
    }
  }

  /** Stops for good: work in flight is dropped and later audio is ignored. A phrase half said is not recognised. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.generation++;
    this.endpointer.flush();
    this.setSpeaking(false);
  }

  private phraseDone(phrase: Float32Array, finishPos: number, arrivedAt: number, batchEnd: number): void {
    const phraseMs = msOf(phrase.length);
    // A phrase cut for length is exactly maxPhraseMs long; one ended by a pause is always shorter, because it loses
    // the pause and gets only the tail back.
    const wasCut = phraseMs >= this.maxPhraseMs - ENDPOINTER_WINDOW_MS / 2;
    const endPos = wasCut
      ? finishPos
      : finishPos - (Math.ceil(this.pauseMs / ENDPOINTER_WINDOW_MS) * WINDOW_SAMPLES - samplesOf(ENDPOINTER_TAIL_MS));
    const startPos = endPos - phrase.length;
    const lead = Math.min(phrase.length, this.preRollSamples(startPos));
    const onsetPos = Math.min(endPos, startPos + lead);
    const speechEndPos = wasCut ? endPos : endPos - samplesOf(ENDPOINTER_TAIL_MS);
    // The newest audio is `batchEnd`, which arrived at `arrivedAt`; anything earlier is that much older.
    const timeOf = (pos: number) => arrivedAt - msOf(batchEnd - pos);
    this.lastFinish = finishPos;
    this.lastFinishWasCut = wasCut;
    // The phrase is [quiet kept from before][speech][tail]: both ends are known, so the quiet is cut by position.
    const keep = samplesOf(ASR_PAD_MS);
    const tail = wasCut ? 0 : samplesOf(ENDPOINTER_TAIL_MS);
    const from = Math.max(0, lead - keep);
    const to = Math.max(from, phrase.length - Math.max(0, tail - keep));
    // slice(), not subarray(): the speech worker is sent the samples, and a view would carry the whole phrase.
    const tight = from === 0 && to === phrase.length ? phrase : phrase.slice(from, to);
    this.recognise(tight, phrase, { startedAt: timeOf(onsetPos), endedAt: Math.max(timeOf(speechEndPos), timeOf(onsetPos)) });
  }

  /**
   * How much of the phrase's start is silence kept from before the speech. The endpointer keeps up to its pre-roll of
   * quiet audio, but only what came since the last phrase ended, so a phrase that begins close behind the previous
   * one (or the start of the stream) has less. When that makes it unknowable, the middle is the best guess and is
   * never more than half the pre-roll out.
   */
  private preRollSamples(startPos: number): number {
    const full = samplesOf(ENDPOINTER_PRE_ROLL_MS);
    if (startPos > this.lastFinish) return full;
    // Speech that carried on past a length cut starts the next piece with nothing before it.
    if (this.lastFinishWasCut) return 0;
    return Math.round(full / 2);
  }

  /** `samples`: the tightly trimmed phrase. `wider`: the same phrase with the endpointer's full padding, for one retry. */
  private recognise(samples: Float32Array, wider: Float32Array, times: { startedAt: number; endedAt: number }): void {
    const generation = this.generation;
    const began = this.deps.now();
    const audioMs = Math.round(msOf(samples.length));
    const transcribe = (audio: Float32Array): Promise<string> => {
      try {
        return this.deps.transcribe(audio);
      } catch (err) {
        return Promise.reject(err);
      }
    };
    const settled = transcribe(samples)
      .then(async (first) => {
        if (first.trim() !== "" || wider.length <= samples.length || generation !== this.generation) return { text: first, retried: false };
        // Nothing heard: one more try with more quiet around it, which brings back some one-word commands.
        return { text: await transcribe(wider), retried: true };
      })
      .then(
        (heard) => ({ ok: true as const, ...heard }),
        (err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.name : "unknown" }),
      );
    // Recognition starts at once (the speech worker queues its own jobs); only delivery waits its turn.
    this.delivery = this.delivery.then(async () => {
      const result = await settled;
      if (generation !== this.generation) return;
      if (!result.ok) {
        // No message: an engine error could quote what it was given.
        this.deps.log.error("control_asr_failed", { audioMs, error: result.error });
        return;
      }
      const text = result.text.trim();
      if (text === "") return;
      this.deps.log.info("control_heard", { audioMs, recogniseMs: Math.max(0, this.deps.now() - began), chars: text.length, retried: result.retried });
      try {
        this.deps.onUtterance({ text, ...times });
      } catch (err) {
        this.deps.log.error("control_utterance_handler_failed", { error: err instanceof Error ? err.name : "unknown" });
      }
    });
  }

  private trackSpeaking(chunk: Float32Array): void {
    let sum = 0;
    for (const s of chunk) sum += s * s;
    if (Math.sqrt(sum / chunk.length) > SPEAKING_RMS) {
      this.quietSamples = 0;
      this.setSpeaking(true);
      return;
    }
    this.quietSamples += chunk.length;
    if (this.quietSamples >= samplesOf(SPEAKING_HANG_MS)) this.setSpeaking(false);
  }

  private setSpeaking(speaking: boolean): void {
    if (speaking === this.speaking) return;
    this.speaking = speaking;
    try {
      this.deps.onSpeaking?.(speaking);
    } catch (err) {
      this.deps.log.error("control_speaking_handler_failed", { error: err instanceof Error ? err.name : "unknown" });
    }
  }
}
