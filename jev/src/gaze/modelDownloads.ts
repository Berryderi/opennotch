// Gaze mode's models (face landmarker, keyword spotter): downloaded once if missing, with a download shared by every
// session that waits on the same model, and damaged files dropped so the next start downloads them again. Used by
// icon mode's controller and cursor mode's.
import { scrubError } from "../core/screen/scrub";
import type { Logger } from "../core/log";
import type { VoiceModel } from "../core/voiceModel";

export interface ModelDeps {
  log: Logger;
  /** The user's profile folder: never shown or logged in an error. */
  profileDir: string;
  now(): number;
  modelReady(model: VoiceModel): boolean;
  /** Pinned, hash-checked download (downloadModel + the guarded fetch). */
  downloadModel(model: VoiceModel): Promise<void>;
  /** Deletes the model's files whose bytes no longer match their pinned hash; returns their names. */
  removeCorruptFiles(model: VoiceModel): Promise<string[]>;
}

export class ModelDownloads {
  /** A download outlives the session that started it; the next session waits on the same one. */
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly deps: ModelDeps) {}

  ensure(model: VoiceModel): Promise<void> {
    if (this.deps.modelReady(model)) return Promise.resolve();
    const running = this.running.get(model.id);
    if (running) return running;
    const started = this.deps.now();
    this.deps.log.info("gaze_model_download_started", { model: model.id });
    const download = this.deps
      .downloadModel(model)
      .then(() => this.deps.log.info("gaze_model_download_finished", { model: model.id, ms: this.deps.now() - started }))
      .finally(() => this.running.delete(model.id));
    this.running.set(model.id, download);
    return download;
  }

  /**
   * The model's sizes looked right but it would not load: drops damaged files so the next activation downloads them
   * again (as the voice model does). Logs file names only: the app's pinned model files.
   */
  removeCorrupt(model: VoiceModel): void {
    this.deps.removeCorruptFiles(model).then(
      (removed) => this.deps.log.warn("gaze_model_checked", { model: model.id, removed }),
      (err: unknown) => this.deps.log.error("gaze_model_check_failed", { model: model.id, error: scrubError(String(err), "", this.deps.profileDir) }),
    );
  }
}
