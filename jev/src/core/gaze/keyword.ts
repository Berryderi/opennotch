/**
 * Hearing gaze mode's phrases ("open it" in icon mode, six in cursor mode): the listener that runs inside the keyword worker (utilityProcess,
 * src/gaze/kwsWorker.ts) and the handle main uses to start, feed and stop that worker. Both take
 * their native / Electron parts injected, so they are tested without either.
 */
import path from "node:path";
import type { Logger } from "../log";
import type { CursorCommand } from "../screen/commands";
import { SAMPLE_RATE } from "../voice";
import { KWS_MODEL } from "./models";
import { scrubError } from "../screen/scrub";

/**
 * What the user says. Two words, not "open": on the user's real microphone (2026-09-28) a lone "open"
 * was heard 10/10 times but also fired 9 times in an hour of normal life (the bar is ≤ 1 an hour).
 */
export const KEYWORD_SPOKEN = "open it";
/** The name the spotter reports on a hit. No space: sherpa-onnx splits the keyword line on spaces. */
export const KEYWORD = "open_it";
/**
 * The keyword list the spotter searches for. Keywords must be spelled in the model's BPE tokens
 * (tokens.txt): "open it" is `▁O P EN ▁IT`; `@open_it` is what the spotter reports when it hears them.
 */
export const KEYWORDS_LINE = `▁O P EN ▁IT @${KEYWORD}`;

/** Which phrases the spotter listens for: icon mode's "open it" alone (v1, unchanged), or cursor mode's six. */
export type KeywordSet = "icons" | "cursor";
const KEYWORD_SETS: readonly string[] = ["icons", "cursor"] satisfies KeywordSet[];

export function isKeywordSet(value: unknown): value is KeywordSet {
  return typeof value === "string" && KEYWORD_SETS.includes(value);
}

/** What each cursor-mode keyword does. "open it" stays from icon mode, as a double click. */
export const CURSOR_KEYWORDS = {
  click_it: "click",
  double_click: "double",
  open_it: "double",
  right_click: "right",
  scroll_down: "scrollDown",
  scroll_up: "scrollUp",
} as const satisfies Record<string, CursorCommand>;

/** A name the spotter reports. Icon mode can only ever report `open_it` (KEYWORD). */
export type KeywordName = keyof typeof CURSOR_KEYWORDS;

export function isKeywordName(value: unknown): value is KeywordName {
  return typeof value === "string" && Object.hasOwn(CURSOR_KEYWORDS, value);
}

/**
 * Cursor mode's six phrases, one per line. Each line has the BPE tokens from the model's own bpe.model (checked
 * 2026-09-29: "open it" gives v1's tokens), then `:boost` and `#threshold` for that phrase (tuned on synthetic
 * speech in the spike, 2026-11-09: boost 0.25, threshold 0.4 passed >=24/30 onsets with no false hits), then
 * `@name`, what the spotter reports. Two words each: a lone "open" misfired 9 times in an hour of the user's
 * normal life.
 */
const CURSOR_KEYWORD_LINES = [
  "▁C LI CK ▁IT :0.25 #0.4 @click_it",
  "▁DO U B LE ▁C LI CK :0.25 #0.4 @double_click",
  "▁O P EN ▁IT :0.25 #0.4 @open_it",
  "▁RIGHT ▁C LI CK :0.25 #0.4 @right_click",
  "▁S C RO LL ▁DOWN :0.25 #0.4 @scroll_down",
  "▁S C RO LL ▁UP :0.25 #0.4 @scroll_up",
] as const;

/** The keyword buffer for a set: v1's line for icon mode, the six lines for cursor mode. */
export function keywordsLine(set: KeywordSet): string {
  return set === "icons" ? KEYWORDS_LINE : CURSOR_KEYWORD_LINES.join("\n");
}
/**
 * Bonus per keyword token, below sherpa-onnx's default 1.0 on purpose. For "open it" on synthetic speech
 * (2 voices × 30 start offsets) 0.1–0.5 all heard it at 27/30 with no false hits in 300 negative trials
 * (lone "open", "open the door", "hope it"…); 1.0 fired on "hope it".
 */
const KEYWORDS_SCORE = 0.25;
/** Minimum keyword probability to report a hit; sherpa-onnx's default (0.1–0.6 measured the same for "open it"). */
const KEYWORDS_THRESHOLD = 0.25;
/** Blanks the model must emit after the last token before a hit counts; sherpa-onnx's default. */
const NUM_TRAILING_BLANKS = 1;
/** The zipformer's feature size, as sherpa-onnx's own keyword-spotter examples configure it. */
const FEATURE_DIM = 80;
/** A 3.3M-parameter model decoding 100 ms at a time needs no more than one thread. */
const THREADS = 1;

const modelFile = (dir: string, prefix: string): string => {
  const f = KWS_MODEL.files.find((file) => file.name.startsWith(prefix));
  if (!f) throw new Error(`${KWS_MODEL.id}: no file named ${prefix}*`);
  return path.join(dir, f.name);
};

/** sherpa-onnx `KeywordSpotter` config for KWS_MODEL in `dir`, listening for `set`. The keywords are passed in memory, so nothing is written to the model folder. */
export function spotterConfig(dir: string, set: KeywordSet = "icons") {
  const keywords = keywordsLine(set);
  return {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: FEATURE_DIM },
    modelConfig: {
      transducer: { encoder: modelFile(dir, "encoder-"), decoder: modelFile(dir, "decoder-"), joiner: modelFile(dir, "joiner-") },
      tokens: modelFile(dir, "tokens.txt"),
      numThreads: THREADS,
      provider: "cpu",
      debug: 0,
    },
    keywordsBuf: keywords,
    keywordsBufSize: Buffer.byteLength(keywords, "utf8"),
    keywordsScore: KEYWORDS_SCORE,
    keywordsThreshold: KEYWORDS_THRESHOLD,
    numTrailingBlanks: NUM_TRAILING_BLANKS,
  };
}

export interface KeywordStream {
  acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void;
}

/** The parts of sherpa-onnx's `KeywordSpotter` the listener uses; a fake in tests. */
export interface Spotter<S extends KeywordStream> {
  createStream(): S;
  isReady(stream: S): boolean;
  decode(stream: S): void;
  getResult(stream: S): { keyword: string };
  reset(stream: S): void;
}

/** One continuous microphone stream: feed it batches, it says when the keyword was heard. */
export class KeywordListener<S extends KeywordStream = KeywordStream> {
  private readonly stream: S;

  constructor(private readonly spotter: Spotter<S>) {
    this.stream = spotter.createStream();
  }

  /** Decodes everything the batch makes ready; returns the keyword if it was heard in it, else null. */
  accept(samples: Float32Array): string | null {
    this.stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
    let heard: string | null = null;
    while (this.spotter.isReady(this.stream)) {
      this.spotter.decode(this.stream);
      const { keyword } = this.spotter.getResult(this.stream);
      if (!keyword) continue;
      heard = keyword;
      // Without a reset the spotter keeps reporting the same utterance.
      this.spotter.reset(this.stream);
    }
    return heard;
  }
}

/** Prefix of the worker's error when the model files would not load. */
export const KWS_LOAD_FAILED = "keyword model failed to load";

export interface KwsRequest {
  samples: Float32Array;
}

export type KwsReply = { type: "ready" } | { type: "keyword"; keyword: KeywordName } | { type: "error"; error: string };

/** The keyword worker as main sees it; `utilityProcess` in the app, a fake in tests. */
export interface KwsWorkerHandle {
  postMessage(message: KwsRequest): void;
  onMessage(callback: (message: KwsReply) => void): void;
  onExit(callback: (code: number) => void): void;
  kill(): void;
}

export interface KeywordEvents {
  /** The model loaded; "open it" can be heard from now on. */
  onReady(): void;
  /** A phrase was heard: always "open it" (open_it) in icon mode. */
  onKeyword(keyword: KeywordName): void;
  /** The worker could not load the model; it exits next. */
  onError(error: string): void;
  /** The worker ended without being stopped. Not restarted: gaze mode decides what to do. */
  onExit(code: number): void;
}

/** Owns the keyword worker for one gaze-mode session: started with the sensors, killed when gaze mode stops. */
export class KeywordWorker {
  private worker: KwsWorkerHandle | null = null;

  constructor(
    private readonly spawn: () => KwsWorkerHandle,
    private readonly log: Logger,
    private readonly events: KeywordEvents,
    /** The user's profile folder: the worker's errors name model files under it, and it is never logged. */
    private readonly profileDir: string,
  ) {}

  start(): void {
    if (this.worker) return;
    const worker = this.spawn();
    this.worker = worker;
    worker.onMessage((reply) => {
      if (this.worker !== worker) return; // An old worker we already stopped or lost.
      if (reply.type === "ready") this.events.onReady();
      else if (reply.type === "keyword") this.events.onKeyword(reply.keyword);
      else {
        this.log.error("kws_failed", { error: scrubError(reply.error, "", this.profileDir) });
        this.events.onError(reply.error);
      }
    });
    worker.onExit((code) => {
      if (this.worker !== worker) return; // Stopped on purpose, or already reported.
      this.worker = null;
      this.log.warn("kws_worker_exit", { code });
      this.events.onExit(code);
    });
  }

  /** One ~100 ms microphone batch; dropped when the worker is not running. */
  feed(samples: Float32Array): void {
    this.worker?.postMessage({ samples });
  }

  stop(): void {
    const worker = this.worker;
    this.worker = null;
    worker?.kill();
  }
}
