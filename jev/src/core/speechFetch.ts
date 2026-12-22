// The speech model's first-run download. The phone is the only way in, and the bridge refuses a command while the model
// is missing, so nothing a command does can be what starts the download: the engine calls ensure() at start, and a
// failed try is repeated here until it works.
import type { Logger } from "./log";
import { modelBytes } from "./voiceModel";

/** Pauses between tries; the last one repeats. A failed try starts its file again, so they grow quickly. */
export const SPEECH_RETRY_MS = [30_000, 120_000, 600_000] as const;

const BYTES_PER_MB = 1_000_000;

export type SpeechStatus = { state: "ready" } | { state: "downloading"; fraction: number } | { state: "failed" };

export interface SpeechFetchDeps {
  ready(): boolean;
  download(onProgress: (fraction: number) => void): Promise<void>;
  after(ms: number, fn: () => void): () => void;
  log: Logger;
}

export class SpeechFetch {
  private running: Promise<void> | null = null;
  private fraction = 0;
  private failures = 0;
  private cancelRetry: (() => void) | null = null;
  private stopped = false;

  constructor(private readonly deps: SpeechFetchDeps) {}

  status(): SpeechStatus {
    if (this.deps.ready()) return { state: "ready" };
    if (this.running === null && this.failures > 0) return { state: "failed" };
    return { state: "downloading", fraction: this.fraction };
  }

  /** Starts the download in the background when the model is missing; a pending retry happens now instead. */
  ensure(): void {
    // The failure is logged and retried in download(); nobody is waiting here.
    if (!this.deps.ready()) this.download().catch(() => {});
  }

  /** For a model that would not load: removes the damaged files, then fetches them again. */
  async repair(removeDamaged: () => Promise<unknown>): Promise<void> {
    await removeDamaged();
    this.ensure();
  }

  /** The one running download, started if there is none. Rejects when this try fails. */
  download(): Promise<void> {
    if (this.running) return this.running;
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.fraction = 0;
    this.deps.log.info("voice_download_started", {});
    this.running = this.deps
      .download((fraction) => (this.fraction = fraction))
      .then(
        () => {
          this.running = null;
          this.fraction = 0;
          this.failures = 0;
          this.deps.log.info("voice_download_finished", {});
        },
        (err: unknown) => {
          this.running = null;
          this.deps.log.error("voice_download_failed", { error: String(err) });
          const pause = SPEECH_RETRY_MS[Math.min(this.failures, SPEECH_RETRY_MS.length - 1)]!;
          this.failures += 1;
          if (!this.stopped) this.cancelRetry = this.deps.after(pause, () => this.ensure());
          throw err;
        },
      );
    return this.running;
  }

  stop(): void {
    this.stopped = true;
    this.cancelRetry?.();
    this.cancelRetry = null;
  }
}

/** What a command is told while the model is not there. */
export function speechWaitText(status: SpeechStatus): string {
  const size = `about ${Math.round(modelBytes() / BYTES_PER_MB / 10) * 10} MB`;
  if (status.state === "failed") {
    return `I couldn't download my speech model. Check the PC's internet connection and free disk space (it needs ${size}). I'm trying again now.`;
  }
  const percent = status.state === "downloading" ? Math.floor(status.fraction * 100) : 100;
  return `I'm still downloading my speech model (first start only, ${size}, ${percent}% so far). Try again in a few minutes.`;
}
