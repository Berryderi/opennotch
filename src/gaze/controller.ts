// Runs gaze mode in main: feeds state.ts its events and performs the effects it returns (sensors on
// and off, opening an icon, the pill, the log). Everything with a side effect is injected (main.ts
// builds the real ones), so this file imports neither electron nor the network.
import { AIM_TARGETS, aimResultFileName, checkAimResult, pickTargets, type AimResultPayload, type AimSummary, type AimTargetResult } from "../core/gaze/aim";
import type { Calibration } from "../core/gaze/calibration";
import type { DesktopIcon } from "../core/gaze/icons";
import { KEYWORD_SPOKEN, KeywordWorker, KWS_LOAD_FAILED, type KwsWorkerHandle } from "../core/gaze/keyword";
import { prettyHotkey } from "../core/gaze/menu";
import { FACE_MODEL, KWS_MODEL } from "../core/gaze/models";
import { openDesktopItem, type OpenDeps } from "../core/gaze/open";
import {
  parseAimCommand,
  parseAudio,
  parseCalibrated,
  parseCalibrateFailed,
  parseGazeError,
  parseHighlight,
  parseRecentred,
  type GazeErrorStage,
  type MainToPage,
  type PageToMain,
} from "../core/gaze/protocol";
import { scrubError } from "../core/gaze/scrub";
import { initialGazeState, step, type GazeEffect, type GazeEvent, type GazeState } from "../core/gaze/state";
import type { Logger } from "../core/log";
import type { VoiceModel } from "../core/voiceModel";

/** How often the idle timeout and the pill's message expiry are checked while gaze mode is on. */
const TICK_MS = 1000;
/** How long an error or "nothing highlighted" stays in the pill before its usual line comes back. */
const PILL_MESSAGE_MS = 4000;

const DOWNLOADING_PILL = "Downloading gaze models…";
const NOTHING_HIGHLIGHTED_PILL = "Nothing highlighted";
const MODELS_FAILED = "Couldn't download the gaze models. Check the internet connection, then try again.";
/** The page didn't load, or its renderer crashed or hung. */
const OVERLAY_FAILED = "The gaze overlay stopped.";
const KWS_FAILED = "The keyword listener stopped.";
const OPEN_FAILED = "Couldn't open that.";
const AIM_NOT_SAVED = "last run NOT saved (see the log)";
/** The page's own error text is logged (scrubbed); the user sees one of these. */
const PAGE_ERRORS: Record<GazeErrorStage, string> = {
  camera: "Couldn't start the camera.",
  model: "Face tracking stopped.",
  mic: "Couldn't start the microphone.",
};

const onPill = (hotkey: string): string => `Gaze on · say ${KEYWORD_SPOKEN} · ${prettyHotkey(hotkey)} to stop`;
/** `status`: whether main saved the last run. The page cannot know, so main says it here and it stays up. */
const aimPill = (hotkey: string, status: string | null): string => ["Aim test", status, `Esc or ${prettyHotkey(hotkey)} to end`].filter((p) => p !== null).join(" · ");

/** What one aim-test run saves to the logs folder: numbers and icon indexes only, never a name or path. */
export interface AimRecord {
  when: string;
  type: "aim";
  kind: "head";
  /** 1 for this process's first run, and so on (the user runs it twice). */
  run: number;
  screen: { w: number; h: number };
  summary: AimSummary;
  results: AimTargetResult[];
}

/** The overlay window as the controller sees it; src/gaze/overlay.ts in the app, a fake in tests. */
export interface OverlayPort<Out extends object = MainToPage, In extends object = PageToMain> {
  send<K extends keyof Out>(channel: K, payload: Out[K]): void;
  /** Messages from this overlay's own page only. The payload is untrusted until validated. */
  on(channel: keyof In, listener: (raw: unknown) => void): void;
  /** Destroys the window, which releases the camera and microphone. */
  close(): void;
}

export interface GazeControllerDeps {
  log: Logger;
  /**
   * `--gaze-aim-test`: every activation in this process is the aim test. Space stands in for "open",
   * so there is no microphone and no keyword worker, and each run's numbers are saved.
   */
  aimTest: boolean;
  /** `gazeHotkey`, for the pill. */
  hotkey: string;
  /** `gazeIdleMs`. */
  idleMs: number;
  /** The user's profile folder: never shown or logged in an error. */
  profileDir: string;
  now(): number;
  /** Calls `fn` every `ms` until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
  /** The primary display in window px (what the overlay covers). */
  screen(): { width: number; height: number };
  /** Desktop icons on the primary display, in window px. Never rejects (the reader logs and returns []). */
  readIcons(): Promise<DesktopIcon[]>;
  modelReady(model: VoiceModel): boolean;
  /** Pinned, hash-checked download (downloadModel + the guarded fetch). */
  downloadModel(model: VoiceModel): Promise<void>;
  /** Deletes the model's files whose bytes no longer match their pinned hash; returns their names. */
  removeCorruptFiles(model: VoiceModel): Promise<string[]>;
  /** `onFailed`: the page did not load, its renderer crashed or hung, or the window closed without `close()`. */
  createOverlay(onFailed: (error: string) => void): OverlayPort;
  spawnKeywordWorker(): KwsWorkerHandle;
  opener: OpenDeps;
  loadCalibration(): Calibration | null;
  saveCalibration(cal: Calibration): void;
  /** Writes one aim-test run to the logs folder as `fileName`. May throw. */
  saveAimResult(fileName: string, record: AimRecord): void;
  /** Gaze mode went from off to on or back (the tray's check mark). */
  onChange(on: boolean): void;
  /**
   * Says why gaze mode just turned off with an error, somewhere that outlives the overlay (the tray's
   * balloon). Gets only the already-scrubbed message.
   */
  notify(text: string): void;
  /** The launcher bar is showing: what the user says is meant for it, not for gaze mode. */
  barVisible(): boolean;
}

/** One gaze-mode session: from startSensors to stopSensors. Late callbacks from an ended one are ignored. */
interface Sensors {
  overlay: OverlayPort | null;
  /** null in the aim test, which listens for Space, not "open". */
  worker: KeywordWorker | null;
  pageReady: boolean;
  /** The keyword model is in and the worker started; gaze mode's idle clock waits for this. */
  listening: boolean;
  /** Only these paths may be opened: the icons sent to this session's page. */
  iconPaths: Set<string>;
  icons: DesktopIcon[] | null;
  stopTick: () => void;
  /** A transient pill message (error, "nothing highlighted") and when it expires. */
  message: { text: string; until: number } | null;
  /** Aim test: whether the last run was saved, for the pill. */
  aimStatus: string | null;
}

export class GazeController {
  private state: GazeState = initialGazeState();
  private sensors: Sensors | null = null;
  /** undefined: not read from disk yet. */
  private calibration: Calibration | null | undefined;
  /** A download outlives the session that started it; the next session waits on the same one. */
  private readonly downloads = new Map<string, Promise<void>>();
  private aimRuns = 0;

  constructor(private readonly deps: GazeControllerDeps) {}

  get on(): boolean {
    return this.state.mode !== "off";
  }

  toggle(): void {
    this.dispatch({ type: "toggle" });
  }

  recalibrate(): void {
    this.dispatch({ type: "recalibrate" });
  }

  /** The session locked (Win+L): gaze turns off, so the camera never runs behind the lock screen. */
  locked(): void {
    this.dispatch({ type: "locked" });
  }

  /** On quit: sensors off without going through the state machine's reasons. */
  stop(): void {
    if (!this.on) return;
    this.stopSensors();
    this.state = initialGazeState();
    this.deps.log.info("gaze_off", { reason: "quit" });
  }

  /** The saved calibration, if it was made on the current screen size (otherwise it would point wrong). */
  private fitForScreen(): Calibration | null {
    if (this.calibration === undefined) this.calibration = this.deps.loadCalibration();
    const cal = this.calibration;
    const { width, height } = this.deps.screen();
    return cal && cal.screen.width === width && cal.screen.height === height ? cal : null;
  }

  private dispatch(event: GazeEvent): void {
    const before = this.state;
    // The aim test waits on Space presses, not a keyword, and a run (9 targets of up to 8 s) outlasts
    // the idle timeout: it ends with Esc or the hotkey instead.
    const idleMs = this.deps.aimTest ? Number.POSITIVE_INFINITY : this.deps.idleMs;
    // Only turning on reads it (a screen lookup), so not every tick and page message pays for it.
    const hasCalibration = event.type === "toggle" && this.fitForScreen() !== null;
    const listening = this.sensors?.listening ?? false;
    const { state, effects } = step(before, event, this.deps.now(), { idleMs, hasCalibration, listening });
    this.state = state;
    for (const effect of effects) this.perform(effect);
    if (state.mode !== before.mode) this.commandPage();
    if ((before.mode === "off") !== (state.mode === "off")) this.deps.onChange(this.on);
  }

  private perform(effect: GazeEffect): void {
    switch (effect.type) {
      case "startSensors":
        return this.startSensors();
      case "stopSensors":
        return this.stopSensors();
      case "openIcon":
        return this.openIcon(effect.path);
      case "showPill":
        return this.showMessage(effect.kind === "error" ? effect.message : NOTHING_HIGHLIGHTED_PILL);
      case "log":
        return this.deps.log.info(effect.event, effect.fields);
    }
  }

  /** Runs `fn` only while `s` is still the live session (the user may have turned gaze off meanwhile). */
  private whenCurrent(s: Sensors, fn: () => void): void {
    if (this.sensors === s) fn();
  }

  private startSensors(): void {
    const worker = this.deps.aimTest
      ? null
      : new KeywordWorker(() => this.deps.spawnKeywordWorker(), this.deps.log, {
          onReady: () => this.deps.log.info("gaze_kws_ready", {}),
          onKeyword: () => this.whenCurrent(s, () => this.onKeyword()),
          // KeywordWorker has logged the cause (kws_failed / kws_worker_exit).
          onError: (error) =>
            this.whenCurrent(s, () => {
              if (error.includes(KWS_LOAD_FAILED)) this.removeCorruptFiles(KWS_MODEL);
              this.dispatch({ type: "fatalError", error: KWS_FAILED });
            }),
          onExit: () => this.whenCurrent(s, () => this.dispatch({ type: "fatalError", error: KWS_FAILED })),
        }, this.deps.profileDir);
    const s: Sensors = {
      overlay: null,
      worker,
      pageReady: false,
      listening: false,
      iconPaths: new Set(),
      icons: null,
      stopTick: this.deps.every(TICK_MS, () => this.whenCurrent(s, () => this.onTick(s))),
      message: null,
      aimStatus: null,
    };
    this.sensors = s;

    // The icon reader (a cold PowerShell start) runs alongside the camera and the re-centre.
    this.deps.readIcons().then(
      (icons) =>
        this.whenCurrent(s, () => {
          s.icons = icons;
          s.iconPaths = new Set(icons.map((i) => i.path));
          if (s.pageReady) s.overlay?.send("gaze:icons", { icons });
        }),
      // Not expected (the reader logs and returns []); without icons nothing is highlighted, so gaze mode stays usable to turn off.
      (err: unknown) => this.deps.log.error("gaze_icons_failed", { error: scrubError(String(err), "", this.deps.profileDir) }),
    );

    // The page loads the face model as soon as it opens, so the overlay waits for that one; the
    // keyword model only gates the worker (and is not needed at all in the aim test).
    const face = this.ensureModel(FACE_MODEL);
    face.then(() => this.startPart(s, "overlay", () => this.openOverlay(s)), () => {});
    const models = [face];
    if (worker) {
      const kws = this.ensureModel(KWS_MODEL);
      kws.then(
        () =>
          this.startPart(s, "keyword", () => {
            s.listening = true;
            worker.start();
            // The idle clock starts here, not at the worker's "ready": a worker stuck loading must
            // still let gaze mode time out (and turn the camera off).
            this.dispatch({ type: "listening" });
            this.sendPill(s);
          }),
        () => {},
      );
      models.push(kws);
    }
    Promise.all(models).catch((err: unknown) =>
      this.whenCurrent(s, () => {
        // A disk error names the model file, which sits under the profile folder.
        this.deps.log.error("gaze_models_failed", { error: scrubError(String(err), "", this.deps.profileDir) });
        this.dispatch({ type: "fatalError", error: MODELS_FAILED });
      }),
    );
  }

  /**
   * Starts the overlay or the keyword worker once its model is in. It runs in a promise callback, where
   * a throw (window or process creation failing) would be lost and leave gaze mode on without it.
   */
  private startPart(s: Sensors, part: "overlay" | "keyword", start: () => void): void {
    this.whenCurrent(s, () => {
      try {
        start();
      } catch (err) {
        this.deps.log.error("gaze_start_failed", { part, error: scrubError(String(err), "", this.deps.profileDir) });
        this.whenCurrent(s, () => this.dispatch({ type: "fatalError", error: part === "overlay" ? OVERLAY_FAILED : KWS_FAILED }));
      }
    });
  }

  /**
   * The model's sizes looked right but it would not load: drops damaged files so the next activation
   * downloads them again (as the voice model does). Logs file names only: the app's pinned model files.
   */
  private removeCorruptFiles(model: VoiceModel): void {
    this.deps.removeCorruptFiles(model).then(
      (removed) => this.deps.log.warn("gaze_model_checked", { model: model.id, removed }),
      (err: unknown) => this.deps.log.error("gaze_model_check_failed", { model: model.id, error: scrubError(String(err), "", this.deps.profileDir) }),
    );
  }

  private stopSensors(): void {
    const s = this.sensors;
    this.sensors = null;
    if (!s) return;
    s.stopTick();
    s.overlay?.close();
    s.worker?.stop();
  }

  private ensureModel(model: VoiceModel): Promise<void> {
    if (this.deps.modelReady(model)) return Promise.resolve();
    const running = this.downloads.get(model.id);
    if (running) return running;
    const started = this.deps.now();
    this.deps.log.info("gaze_model_download_started", { model: model.id });
    const download = this.deps
      .downloadModel(model)
      .then(() => this.deps.log.info("gaze_model_download_finished", { model: model.id, ms: this.deps.now() - started }))
      .finally(() => this.downloads.delete(model.id));
    this.downloads.set(model.id, download);
    return download;
  }

  private openOverlay(s: Sensors): void {
    const overlay = this.deps.createOverlay(() => this.whenCurrent(s, () => this.dispatch({ type: "fatalError", error: OVERLAY_FAILED })));
    s.overlay = overlay;
    const listen = (channel: keyof PageToMain, handle: (raw: unknown) => void): void =>
      overlay.on(channel, (raw) => this.whenCurrent(s, () => handle(raw)));
    const invalid = (channel: keyof PageToMain): void => this.deps.log.warn("gaze_message_invalid", { channel });

    listen("gaze:ready", () => this.onPageReady(s));
    listen("gaze:error", (raw) => {
      const e = parseGazeError(raw);
      if (!e) return invalid("gaze:error");
      this.deps.log.error("gaze_page_error", { stage: e.stage, error: scrubError(e.error, "", this.deps.profileDir) });
      if (e.stage === "model") this.removeCorruptFiles(FACE_MODEL);
      this.dispatch({ type: "fatalError", error: PAGE_ERRORS[e.stage] });
    });
    listen("gaze:calibrated", (raw) => {
      const c = parseCalibrated(raw);
      if (!c) return invalid("gaze:calibrated");
      if (this.state.mode === "calibrating") this.save(c.calibration);
      this.dispatch({ type: "calibrated", ok: true });
    });
    listen("gaze:calibrate-failed", (raw) => {
      const f = parseCalibrateFailed(raw);
      if (!f) return invalid("gaze:calibrate-failed");
      this.dispatch({ type: "calibrated", ok: false, error: scrubError(f.error, "", this.deps.profileDir) });
    });
    listen("gaze:recentred", (raw) => {
      const r = parseRecentred(raw);
      if (!r) return invalid("gaze:recentred");
      // The page reports {0,0} when it saw no face during the re-centre, and goes live anyway (as the probe did).
      const { x, y } = r.offset;
      this.deps.log.info("gaze_recentred", { x: Math.round(x), y: Math.round(y), noFace: x === 0 && y === 0 });
      this.dispatch({ type: "recentred" });
    });
    listen("gaze:highlight", (raw) => {
      const h = parseHighlight(raw);
      if (!h) return invalid("gaze:highlight");
      // The renderer only ever chooses among the icons main sent; any other path is never opened.
      if (h.path !== null && !s.iconPaths.has(h.path)) {
        this.deps.log.warn("gaze_payload_invalid", { channel: "gaze:highlight" });
        return;
      }
      this.dispatch({ type: "highlight", path: h.path });
    });
    const worker = s.worker;
    if (worker) {
      listen("gaze:audio", (raw) => {
        const samples = parseAudio(raw);
        if (!samples) return invalid("gaze:audio");
        worker.feed(samples);
      });
    }
    if (this.deps.aimTest) {
      listen("gaze:aim-result", (raw) => {
        // The page must have aimed at exactly the targets main picks from the icons it sent.
        const check = checkAimResult(raw, pickTargets(s.icons ?? [], AIM_TARGETS));
        if (check.ok) return this.saveAimResult(s, check.result);
        this.deps.log.warn("gaze_aim_result_invalid", check.reason === "entry" ? { reason: check.reason, index: check.index } : { reason: check.reason });
        this.setAimStatus(s, AIM_NOT_SAVED);
      });
      listen("gaze:aim-command", (raw) => {
        const c = parseAimCommand(raw);
        if (!c) return invalid("gaze:aim-command");
        // "end" is Esc: gaze mode off, as the hotkey would; the app keeps running.
        this.dispatch(c.command === "end" ? { type: "toggle" } : { type: "recalibrate" });
      });
    }
  }

  /** The page's listeners exist now: send it everything it has been waiting for. */
  private onPageReady(s: Sensors): void {
    s.pageReady = true;
    this.deps.log.info("gaze_page_ready", {});
    const { width, height } = this.deps.screen();
    s.overlay?.send("gaze:init", { screen: { w: width, h: height }, calibration: this.fitForScreen()?.fit ?? null, aimTest: this.deps.aimTest });
    this.sendPill(s);
    if (s.icons) s.overlay?.send("gaze:icons", { icons: s.icons });
    this.commandPage();
  }

  /** Calibration and re-centre are run by the page; this asks for whichever the state has just entered. */
  private commandPage(): void {
    const s = this.sensors;
    if (!s?.pageReady || !s.overlay) return;
    if (this.state.mode === "calibrating") s.overlay.send("gaze:calibrate", {});
    else if (this.state.mode === "recentring") s.overlay.send("gaze:recentre", {});
  }

  private sendPill(s: Sensors): void {
    if (!s.pageReady || !s.overlay) return;
    const usual = this.deps.aimTest ? aimPill(this.deps.hotkey, s.aimStatus) : s.listening ? onPill(this.deps.hotkey) : DOWNLOADING_PILL;
    const text = s.message?.text ?? usual;
    s.overlay.send("gaze:pill", { text });
  }

  private onKeyword(): void {
    // "open Spotify" said into the bar would otherwise also open the highlighted desktop icon.
    if (this.deps.barVisible()) {
      this.deps.log.info("gaze_keyword_ignored", { reason: "bar" });
      return;
    }
    this.dispatch({ type: "keyword" });
  }

  private showMessage(text: string): void {
    const s = this.sensors;
    if (!s) {
      // Gaze mode has just turned off with an error and the overlay is gone: say why in the tray.
      this.deps.log.info("gaze_notified", { message: text });
      this.deps.notify(text);
      return;
    }
    if (!s.pageReady) {
      // The page isn't up yet: the log is the only place left to say it.
      this.deps.log.warn("gaze_message_unshown", { message: text });
      return;
    }
    s.message = { text, until: this.deps.now() + PILL_MESSAGE_MS };
    this.sendPill(s);
  }

  private onTick(s: Sensors): void {
    if (s.message && this.deps.now() >= s.message.until) {
      s.message = null;
      this.sendPill(s);
    }
    this.dispatch({ type: "tick" });
  }

  private save(cal: Calibration): void {
    this.calibration = cal;
    try {
      this.deps.saveCalibration(cal);
    } catch (err) {
      // Still used for this session; the next activation calibrates again.
      this.deps.log.error("gaze_calibration_save_failed", { error: scrubError(String(err), "", this.deps.profileDir) });
    }
  }

  private saveAimResult(s: Sensors, { summary, results }: AimResultPayload): void {
    const when = new Date(this.deps.now());
    const { width, height } = this.deps.screen();
    const run = ++this.aimRuns;
    this.deps.log.info("gaze_aim_result", { run, ...summary });
    const record: AimRecord = { when: when.toISOString(), type: "aim", kind: "head", run, screen: { w: width, h: height }, summary, results };
    try {
      this.deps.saveAimResult(aimResultFileName(when), record);
      this.setAimStatus(s, `run ${run} saved in the logs folder`);
    } catch (err) {
      // The summary is in the log line above; the per-target numbers are lost.
      this.deps.log.error("gaze_aim_save_failed", { error: scrubError(String(err), "", this.deps.profileDir) });
      this.setAimStatus(s, AIM_NOT_SAVED);
    }
  }

  private setAimStatus(s: Sensors, status: string): void {
    s.aimStatus = status;
    this.sendPill(s);
  }

  private openIcon(itemPath: string): void {
    const s = this.sensors;
    if (!s) return;
    const done = (event: GazeEvent): void => this.whenCurrent(s, () => this.dispatch(event));
    openDesktopItem(itemPath, this.deps.opener).then(
      (result) => done(result.ok ? { type: "openResult", ok: true } : { type: "openResult", ok: false, error: scrubError(result.error, itemPath, this.deps.profileDir) }),
      // openDesktopItem catches its own failures; this is only a guard.
      () => done({ type: "openResult", ok: false, error: OPEN_FAILED }),
    );
  }
}
