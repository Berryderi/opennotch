import type { Logger } from "./log";

/** What the speech model expects; the bar records at this rate. */
export const SAMPLE_RATE = 16_000;
/** A phrase is cut here even if the speaker has not paused, so noise that never stops cannot hold one open. */
export const MAX_LISTEN_MS = 30_000;
/** Prefix of the worker's error when the model files would not load. */
export const MODEL_LOAD_FAILED = "voice model failed to load";

/** Sentence punctuation followed by a space or the end; dots inside names ("claude.ai") are kept. */
const SENTENCE_BREAK = /\s*[.!?;:]+(?=\s|$)/g;

/** The engine punctuates speech as sentences; the splitter needs commas between items. */
export function cleanTranscript(text: string): string {
  return text
    .replace(SENTENCE_BREAK, ",")
    .replace(/\s*,[\s,]*/g, ", ")
    .replace(/^[\s,]+|[\s,]+$/g, "")
    .replace(/\s+/g, " ");
}

/**
 * Runs jobs one after another in the order given. The speech worker decodes off its main thread,
 * so without this a short phrase could finish before a long one said first, and two decodes would
 * share one recogniser.
 */
export function serially(): <T>(job: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const next = last.then(job, job);
    last = next.catch(() => {});
    return next;
  };
}

export interface WorkerRequest {
  id: number;
  samples: Float32Array;
}

export type WorkerReply = { id: number; text: string } | { id: number; error: string };

/** The background process as the engine sees it; `utilityProcess` in the app, a fake in tests. */
export interface WorkerHandle {
  postMessage(message: WorkerRequest): void;
  onMessage(callback: (message: WorkerReply) => void): void;
  onExit(callback: (code: number) => void): void;
  kill(): void;
}

export interface VoiceEngineOptions {
  /** A recognition taking longer than this means the worker is stuck. */
  timeoutMs: number;
  /** The loaded model holds ~280 MB, so an unused worker is stopped after this long. */
  idleMs: number;
}

interface Pending {
  resolve(text: string): void;
  reject(err: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** Owns the speech worker: starts it on demand, times out stuck work, stops it when idle. */
export class VoiceEngine {
  private worker: WorkerHandle | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly spawn: () => WorkerHandle,
    private readonly log: Logger,
    private readonly options: VoiceEngineOptions,
  ) {}

  /** Called when listening starts, so the model loads while the user speaks. */
  warm(): void {
    this.ensureWorker();
    this.armIdle();
  }

  transcribe(samples: Float32Array): Promise<string> {
    const worker = this.ensureWorker();
    clearTimeout(this.idleTimer);
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.log.error("voice_failed", { stage: "recognise", error: "timeout", timeoutMs: this.options.timeoutMs });
        this.stop(new Error("Speech recognition took longer than expected."));
      }, this.options.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, samples });
    });
  }

  /** Stops the worker; anything still waiting is rejected with `reason`. */
  stop(reason: Error = new Error("Speech recognition was stopped.")): void {
    const worker = this.worker;
    this.worker = null;
    clearTimeout(this.idleTimer);
    this.rejectAll(reason);
    worker?.kill();
  }

  private ensureWorker(): WorkerHandle {
    if (this.worker) return this.worker;
    const worker = this.spawn();
    this.worker = worker;
    worker.onMessage((reply) => this.settle(reply));
    worker.onExit((code) => {
      if (this.worker !== worker) return; // An old worker we already replaced or stopped.
      this.worker = null;
      clearTimeout(this.idleTimer);
      this.log.warn("voice_worker_exit", { code });
      this.rejectAll(new Error("Speech recognition stopped unexpectedly."));
    });
    return worker;
  }

  private settle(reply: WorkerReply): void {
    const p = this.pending.get(reply.id);
    if (!p) return;
    this.pending.delete(reply.id);
    clearTimeout(p.timer);
    if ("error" in reply) p.reject(new Error(reply.error));
    else p.resolve(cleanTranscript(reply.text));
    if (this.pending.size === 0) this.armIdle();
  }

  private rejectAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private armIdle(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.pending.size > 0) return;
      this.log.info("voice_worker_idle_stop", { idleMs: this.options.idleMs });
      this.stop();
    }, this.options.idleMs);
  }
}
