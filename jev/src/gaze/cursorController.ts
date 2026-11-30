// Runs gaze cursor mode in main: the real pointer follows the head across every display, snaps to the clickable items
// the pointer helper finds, and voice commands click, double-click, right-click and scroll. Feeds cursorState.ts its
// events and performs the effects it returns. Everything with a side effect is injected (main.ts builds the real
// ones), so this file imports neither electron nor the network.
import type { CursorCommand } from "../core/screen/commands";
import { cueAnchor } from "../core/gaze/cue";
import { calibrationDots, CURSOR_CALIBRATION_VERSION, fitsLayout, type CursorCalibration } from "../core/gaze/cursorCalibration";
import { CursorHelper, HelperError, type HelperAction, type HelperProcess } from "../core/gaze/cursorHelper";
import { parseCursorCalibrated, parsePoint, type CursorMainToPage, type CursorPageToMain, type DrawPayload, type OverlayRole } from "../core/gaze/cursorProtocol";
import { cursorStep, initialCursorState, type CursorEffect, type CursorEvent, type CursorState } from "../core/gaze/cursorState";
import {
  CLICK_CUE_MS,
  CUE_BOX_PX,
  CUE_ESCAPE_PX,
  CUE_MARGIN_PX,
  FIT_TERMS,
  HAND_RELEASE_MS,
  HELPER_START_TIMEOUT_MS,
  HELPER_TIMEOUT_MS,
  LOOKUP_REFRESH_MS,
  NEAR_MOVE_PX,
  POINTER_HISTORY_MS,
  PRE_SPEECH_MS,
  SCROLL_NOTCHES,
  SNAP_DWELL_MS,
  SNAP_HOLD_PX,
  SNAP_HYSTERESIS,
  SNAP_RADIUS_PX,
  UIA_RATE_HZ,
} from "../core/gaze/cursorTuning";
import { centre, clampToLayout, displayAt, primaryOf, rectToLocal, roundPoint, sameRects, toLocal, type Layout, type LayoutDisplay, type Rect } from "../core/screen/displays";
import { FEATURE_COUNT } from "../core/gaze/features";
import { HandGuard, type HandStep, type PointerReply } from "../core/gaze/hand";
import { CURSOR_KEYWORDS, KeywordWorker, KWS_LOAD_FAILED, type KeywordName, type KwsWorkerHandle } from "../core/gaze/keyword";
import { prettyHotkey } from "../core/gaze/menu";
import { FACE_MODEL, KWS_MODEL } from "../core/gaze/models";
import type { Point } from "../core/gaze/pointer";
import { parseAudio, parseCalibrateFailed, parseGazeError, parseRecentred, type GazeErrorStage } from "../core/gaze/protocol";
import { scrubError } from "../core/screen/scrub";
import { pointerTarget, SnapDwell, type Clickable } from "../core/gaze/snap";
import type { OverlayPort } from "./controller";
import { CursorAim, type Aim2Record, type AimWindowPort } from "./cursorAim";
import { ModelDownloads, type ModelDeps } from "./modelDownloads";

/** How often the idle timeout and the pill's message expiry are checked while gaze is on. */
const TICK_MS = 1000;
/** How long an error or "Cancelled" stays in the pill before its usual line comes back. */
const PILL_MESSAGE_MS = 4000;
const MS_PER_SECOND = 1000;

const DOWNLOADING_PILL = "Downloading gaze models…";
const NO_FACE_PILL = "No face — look at the screen";
const RECENTRE_PILL = "Point your nose at the dot";
const calibratePill = (dots: number): string => `Point your nose at each dot: turn your head a little, your eyes can follow. ${dots} dots.`;
const onPill = (hotkey: string): string => `Gaze on · say click it · ${prettyHotkey(hotkey)} to stop`;
const externalPill = (hotkey: string): string => `Head pointer on · say click it · ${prettyHotkey(hotkey)} to stop`;
const MODELS_FAILED = "Couldn't download the gaze models. Check the internet connection, then try again.";
/** A page didn't load, or its renderer crashed or hung. */
const OVERLAY_FAILED = "The gaze overlay stopped.";
const KWS_FAILED = "The keyword listener stopped.";
const HELPER_FAILED = "The pointer helper stopped.";
const PILLS = { cancelled: "Cancelled", elevated: "Can't click in an admin window", failed: "Couldn't do that." } as const;
/** The page's own error text is logged (scrubbed); the user sees one of these. */
const PAGE_ERRORS: Record<GazeErrorStage, string> = {
  camera: "Couldn't start the camera.",
  model: "Face tracking stopped.",
  mic: "Couldn't start the microphone.",
};

export type CursorOverlayPort = OverlayPort<CursorMainToPage, CursorPageToMain>;

export interface CursorControllerDeps extends ModelDeps {
  /** `gazeHotkey`, for the pill. */
  hotkey: string;
  /** `gazeIdleMs(config)`: cursor mode's idle time. */
  idleMs: number;
  /** Calls `fn` every `ms` until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
  /** Calls `fn` once after `ms`, unless the returned function is called first. */
  after(ms: number, fn: () => void): () => void;
  /** Every display now, in physical and DIP pixels. */
  layout(): Layout;
  /**
   * One overlay window. The tracker (primary display) is always created first: its window sets the shared session's
   * request filter and camera permission. `onFailed`: the page didn't load, its renderer crashed or hung, or the
   * window closed without `close()`.
   */
  createOverlay(display: LayoutDisplay, role: OverlayRole, onFailed: (error: string) => void): CursorOverlayPort;
  spawnKeywordWorker(): KwsWorkerHandle;
  spawnHelper(): HelperProcess;
  loadCalibration(): CursorCalibration | null;
  saveCalibration(cal: CursorCalibration): void;
  /** Gaze went from off to on or back (the tray's check mark). */
  onChange(on: boolean): void;
  /** Says why gaze turned off with an error, somewhere that outlives the overlays (the tray's balloon). Gets only scrubbed text. */
  notify(text: string): void;
  /** The launcher bar is showing: what the user says is meant for it. */
  barVisible(): boolean;
  /**
   * `--gaze-aim-test`: every activation is aim test v2. Space stands in for "click it", so there is no microphone and
   * no keyword worker, no idle timeout, and each run's numbers are saved.
   */
  aimTest: boolean;
  /**
   * Where commands come from. "keywords" (default): the six-phrase keyword spotter. "external": the voice controller owns speech
   * and calls `command()`; no keyword worker or model, the tracker page's microphone stays off, and idle is the caller's.
   */
  commands?: "keywords" | "external";
  createAimWindow(display: LayoutDisplay, onFailed: (error: string) => void): AimWindowPort;
  /** Writes one aim-test run to the logs folder as `fileName`. May throw. */
  saveAimResult(fileName: string, record: Aim2Record): void;
}

/** One gaze session, from startSensors to stopSensors. Late callbacks from an ended one are ignored. */
interface Session {
  layout: Layout;
  overlays: Map<number, CursorOverlayPort>;
  /** Displays whose page has said it is ready. */
  ready: Set<number>;
  worker: KeywordWorker | null;
  aim: CursorAim | null;
  helper: CursorHelper;
  helperReady: boolean;
  /** The keyword model is in and the worker started: gaze's idle clock waits for this. */
  listening: boolean;
  stopTick: () => void;
  cancelCueTimer: (() => void) | null;
  /** The cue being shown; `id` tells the page a new cue from the same one. */
  cue: { anchor: Rect; ms: number; id: number } | null;
  /** A transient pill message (an error, "Cancelled") and when it expires. */
  message: { text: string; until: number } | null;
  noFace: boolean;
  /** The latest gaze point (physical px, clamped onto a display); null before the first face. */
  gaze: Point | null;
  /** The calibration or re-centre dot the tracker is sampling (physical px). */
  dot: Point | null;
  /** Where the pointer went over the last POINTER_HISTORY_MS, oldest first: a spoken command acts where it was before the phrase began. */
  history: { t: number; target: Point; snapped: Clickable | null }[];
  /** What the last lookup found (control types and rectangles only). */
  items: Clickable[];
  lookup: { busy: boolean; at: Point | null; lastAt: number };
  snapped: Clickable | null;
  dwell: SnapDwell;
  hand: HandGuard;
  move: { busy: boolean; pending: Point | null; after: (() => void)[] };
  /** The last picture sent to each display, so an unchanged one isn't sent again (the point comes ~30 times a second). */
  drawn: Map<number, string>;
  stats: { lookups: number; lookupMsTotal: number; lookupMsMax: number; lookupFailures: number; blockedMoves: number; handTakeovers: number };
}

/** What each command asks the helper to do; scrolling turns the wheel by about one screen. */
function helperAction(command: CursorCommand): HelperAction {
  switch (command) {
    case "click":
      return { kind: "click" };
    case "double":
      return { kind: "double" };
    case "right":
      return { kind: "right" };
    case "scrollDown":
      return { kind: "scroll", notches: -SCROLL_NOTCHES };
    case "scrollUp":
      return { kind: "scroll", notches: SCROLL_NOTCHES };
  }
}

export class CursorController {
  private state: CursorState = initialCursorState();
  private session: Session | null = null;
  /** undefined: not read from disk yet. */
  private calibration: CursorCalibration | null | undefined;
  private readonly models: ModelDownloads;
  private cueIds = 0;
  private readonly external: boolean;

  constructor(private readonly deps: CursorControllerDeps) {
    this.models = new ModelDownloads(deps);
    this.external = deps.commands === "external";
  }

  get on(): boolean {
    return this.state.mode !== "off";
  }

  toggle(): void {
    this.dispatch({ type: "toggle" });
  }

  recalibrate(): void {
    this.dispatch({ type: "recalibrate" });
  }

  /**
   * A command from outside (the voice controller): acts where the pointer was just before the phrase began (`heardAt` is the
   * deps.now() clock). False when gaze is not on or there is no pointer yet. Only for `commands: "external"`.
   */
  command(command: CursorCommand, heardAt: number): boolean {
    const s = this.session;
    if (!s || !this.external || this.state.mode !== "on") return false;
    return this.issue(s, command, this.pointerAt(s, heardAt - PRE_SPEECH_MS));
  }

  /** A spoken "cancel": drops a click that is waiting on its cue. */
  cancelCue(): void {
    this.dispatch({ type: "cancelCue" });
  }

  /** The session locked (Win+L): Windows won't let the helper see or drive anything there, so gaze turns off. */
  locked(): void {
    this.dispatch({ type: "locked" });
  }

  /** A display was added, removed or changed: gaze turns off if the layout it runs on is no longer the real one. */
  displaysChanged(): void {
    const s = this.session;
    if (!s || sameRects(s.layout.map((d) => d.phys), this.deps.layout().map((d) => d.phys))) return;
    this.dispatch({ type: "displaysChanged" });
  }

  /** On quit: sensors off without going through the state machine's reasons. */
  stop(): void {
    if (!this.on) return;
    this.stopSensors();
    this.state = initialCursorState();
    this.deps.log.info("gaze_off", { reason: "quit" });
  }

  /** The saved calibration, if it was made on these displays (otherwise it would point wrong). */
  private savedFit(layout: Layout): CursorCalibration | null {
    if (this.calibration === undefined) this.calibration = this.deps.loadCalibration();
    const cal = this.calibration;
    return cal && fitsLayout(cal, layout) ? cal : null;
  }

  private dispatch(event: CursorEvent): void {
    const before = this.state;
    // Only turning on reads it (a file and a display lookup), so not every frame pays for it.
    const hasCalibration = event.type === "toggle" && before.mode === "off" && this.savedFit(this.deps.layout()) !== null;
    const listening = this.session?.listening ?? false;
    const { state, effects } = cursorStep(before, event, this.deps.now(), { idleMs: this.deps.aimTest || this.external ? Number.POSITIVE_INFINITY : this.deps.idleMs, cueMs: CLICK_CUE_MS, cueMarginPx: CUE_MARGIN_PX, cueEscapePx: CUE_ESCAPE_PX, hasCalibration, listening });
    this.state = state;
    for (const effect of effects) this.perform(effect);
    const s = this.session;
    if (s) {
      if (before.mode !== "on" && state.mode === "on") s.aim?.start();
      if (state.mode !== before.mode) this.commandPage(s);
      this.redraw(s);
    }
    if ((before.mode === "off") !== (state.mode === "off")) this.deps.onChange(this.on);
  }

  private perform(effect: CursorEffect): void {
    switch (effect.type) {
      case "startSensors":
        return this.startSensors();
      case "stopSensors":
        return this.stopSensors();
      case "showCue":
        return this.showCue(effect.anchor, effect.ms);
      case "hideCue":
        return this.hideCue();
      case "act":
        return this.act(effect.command);
      case "showPill":
        if (effect.kind === "cancelled") this.session?.aim?.cancelled();
        return this.showMessage(effect.kind === "error" ? effect.message : PILLS[effect.kind]);
      case "log":
        return this.deps.log.info(effect.event, effect.fields);
    }
  }

  /** Runs `fn` only while `s` is still the live session (the user may have turned gaze off meanwhile). */
  private whenCurrent(s: Session, fn: () => void): void {
    if (this.session === s) fn();
  }

  private scrub(err: unknown): string {
    return scrubError(String(err), "", this.deps.profileDir);
  }

  private startSensors(): void {
    const worker = this.deps.aimTest || this.external
      ? null
      : new KeywordWorker(
          () => this.deps.spawnKeywordWorker(),
          this.deps.log,
          {
            onReady: () => this.deps.log.info("gaze_kws_ready", {}),
            onKeyword: (keyword) => this.whenCurrent(s, () => this.onKeyword(s, keyword)),
            // KeywordWorker has logged the cause (kws_failed / kws_worker_exit).
            onError: (error) =>
              this.whenCurrent(s, () => {
                if (error.includes(KWS_LOAD_FAILED)) this.models.removeCorrupt(KWS_MODEL);
                this.dispatch({ type: "fatalError", error: KWS_FAILED });
              }),
            onExit: () => this.whenCurrent(s, () => this.dispatch({ type: "fatalError", error: KWS_FAILED })),
          },
          this.deps.profileDir,
        );
    const helper = new CursorHelper(
      () => this.deps.spawnHelper(),
      this.deps.log,
      { onExit: () => this.whenCurrent(s, () => this.dispatch({ type: "fatalError", error: HELPER_FAILED })) },
      { after: (ms, fn) => this.deps.after(ms, fn) },
      HELPER_TIMEOUT_MS,
      HELPER_START_TIMEOUT_MS,
    );
    const layout = this.deps.layout();
    const s: Session = {
      layout,
      overlays: new Map(),
      ready: new Set(),
      worker,
      aim: this.deps.aimTest
        ? new CursorAim(
            {
              log: this.deps.log,
              now: () => this.deps.now(),
              after: (ms, fn) => this.deps.after(ms, () => this.whenCurrent(s, fn)),
              profileDir: this.deps.profileDir,
              createAimWindow: (display, onFailed) => this.deps.createAimWindow(display, (error) => this.whenCurrent(s, () => onFailed(error))),
              saveResult: (fileName, record) => this.deps.saveAimResult(fileName, record),
              click: () => this.whenCurrent(s, () => this.commandNow(s, "click")),
              end: () => this.whenCurrent(s, () => this.dispatch({ type: "toggle" })),
              recalibrate: () => this.whenCurrent(s, () => this.dispatch({ type: "recalibrate" })),
              failed: (error) => this.whenCurrent(s, () => this.dispatch({ type: "fatalError", error })),
            },
            layout,
          )
        : null,
      helper,
      helperReady: false,
      // External commands need no model, so the state machine may count idle (the caller's) from the first live frame.
      listening: this.external,
      stopTick: this.deps.every(TICK_MS, () => this.whenCurrent(s, () => this.onTick(s))),
      cancelCueTimer: null,
      cue: null,
      message: null,
      noFace: false,
      gaze: null,
      dot: null,
      history: [],
      items: [],
      lookup: { busy: false, at: null, lastAt: Number.NEGATIVE_INFINITY },
      snapped: null,
      dwell: new SnapDwell(),
      hand: new HandGuard(HAND_RELEASE_MS),
      move: { busy: false, pending: null, after: [] },
      drawn: new Map(),
      stats: { lookups: 0, lookupMsTotal: 0, lookupMsMax: 0, lookupFailures: 0, blockedMoves: 0, handTakeovers: 0 },
    };
    this.session = s;

    // The helper compiles its C# on start: it runs alongside the model check and the camera.
    const helperStarted = this.deps.now();
    helper.start().then(
      () =>
        this.whenCurrent(s, () => {
          s.helperReady = true;
          this.deps.log.info("gaze_helper_ready", { ms: this.deps.now() - helperStarted });
        }),
      (err: unknown) =>
        this.whenCurrent(s, () => {
          this.deps.log.error("gaze_helper_failed", { stage: "start", error: this.scrub(err) });
          this.dispatch({ type: "fatalError", error: HELPER_FAILED });
        }),
    );

    // The page loads the face model as soon as it opens, so the overlays wait for that one; the keyword model only gates the worker.
    const face = this.models.ensure(FACE_MODEL);
    face.then(() => this.startPart(s, "overlay", () => this.openOverlays(s)), () => {});
    const parts: Promise<unknown>[] = [face];
    if (worker) {
      const kws = this.models.ensure(KWS_MODEL);
      kws.then(
        () =>
          this.startPart(s, "keyword", () => {
            s.listening = true;
            worker.start();
            // The idle clock starts here, not at the worker's "ready": a worker stuck loading must still let gaze time out.
            this.dispatch({ type: "listening" });
          }),
        () => {},
      );
      parts.push(kws);
    }
    Promise.all(parts).catch((err: unknown) =>
      this.whenCurrent(s, () => {
        // A disk error names the model file, which sits under the profile folder.
        this.deps.log.error("gaze_models_failed", { error: this.scrub(err) });
        this.dispatch({ type: "fatalError", error: MODELS_FAILED });
      }),
    );
  }

  /** Starts the overlays or the keyword worker once its model is in; a throw here would otherwise be lost in a promise callback. */
  private startPart(s: Session, part: "overlay" | "keyword", start: () => void): void {
    this.whenCurrent(s, () => {
      try {
        start();
      } catch (err) {
        this.deps.log.error("gaze_start_failed", { part, error: this.scrub(err) });
        this.whenCurrent(s, () => this.dispatch({ type: "fatalError", error: part === "overlay" ? OVERLAY_FAILED : KWS_FAILED }));
      }
    });
  }

  private stopSensors(): void {
    const s = this.session;
    this.session = null;
    if (!s) return;
    s.stopTick();
    s.cancelCueTimer?.();
    for (const overlay of s.overlays.values()) overlay.close();
    s.aim?.close();
    s.worker?.stop();
    s.helper.stop();
    // Counts and timings only: never what the lookups found.
    const { lookups, lookupMsTotal, lookupMsMax, lookupFailures, blockedMoves, handTakeovers } = s.stats;
    this.deps.log.info("gaze_cursor_stats", { lookups, lookupMsMean: lookups > 0 ? Math.round(lookupMsTotal / lookups) : null, lookupMsMax, lookupFailures, blockedMoves, handTakeovers });
  }

  private openOverlays(s: Session): void {
    const primary = primaryOf(s.layout);
    this.openOverlay(s, primary, "tracker");
    for (const d of s.layout) if (d !== primary) this.openOverlay(s, d, "draw");
  }

  private openOverlay(s: Session, d: LayoutDisplay, role: OverlayRole): void {
    const overlay = this.deps.createOverlay(d, role, () => this.whenCurrent(s, () => this.dispatch({ type: "fatalError", error: OVERLAY_FAILED })));
    s.overlays.set(d.id, overlay);
    const listen = (channel: keyof CursorPageToMain, handle: (raw: unknown) => void): void => overlay.on(channel, (raw) => this.whenCurrent(s, () => handle(raw)));
    const invalid = (channel: keyof CursorPageToMain): void => this.deps.log.warn("gaze_message_invalid", { channel });
    listen("cursor:ready", () => this.onPageReady(s, d, role));
    // A draw overlay only draws: nothing else it might send is listened to.
    if (role === "draw") return;
    listen("cursor:error", (raw) => {
      const e = parseGazeError(raw);
      if (!e) return invalid("cursor:error");
      this.deps.log.error("gaze_page_error", { stage: e.stage, error: this.scrub(e.error) });
      if (e.stage === "model") this.models.removeCorrupt(FACE_MODEL);
      this.dispatch({ type: "fatalError", error: PAGE_ERRORS[e.stage] });
    });
    listen("cursor:calibrated", (raw) => {
      const c = parseCursorCalibrated(raw);
      if (!c || c.fit.mean.length !== FEATURE_COUNT[FIT_TERMS]) return invalid("cursor:calibrated");
      if (this.state.mode === "calibrating") this.save({ version: CURSOR_CALIBRATION_VERSION, terms: FIT_TERMS, fit: c.fit, displays: s.layout.map((l) => ({ ...l.phys })) });
      this.dispatch({ type: "calibrated", ok: true });
    });
    listen("cursor:calibrate-failed", (raw) => {
      const f = parseCalibrateFailed(raw);
      if (!f) return invalid("cursor:calibrate-failed");
      this.dispatch({ type: "calibrated", ok: false, error: this.scrub(f.error) });
    });
    listen("cursor:recentred", (raw) => {
      const r = parseRecentred(raw);
      if (!r) return invalid("cursor:recentred");
      // The page reports {0,0} when it saw no face during the re-centre, and goes live anyway (as icon mode).
      const { x, y } = r.offset;
      this.deps.log.info("gaze_recentred", { x: Math.round(x), y: Math.round(y), noFace: x === 0 && y === 0 });
      this.dispatch({ type: "recentred" });
    });
    listen("cursor:dot", (raw) => {
      const p = parsePoint(raw);
      if (!p) return invalid("cursor:dot");
      s.dot = p.at;
      this.redraw(s);
    });
    listen("cursor:point", (raw) => {
      const p = parsePoint(raw);
      if (!p) return invalid("cursor:point");
      this.onPoint(s, p.at);
    });
    listen("cursor:audio", (raw) => {
      const samples = parseAudio(raw);
      if (!samples) return invalid("cursor:audio");
      s.worker?.feed(samples);
    });
  }

  /** A page's listeners exist now: the tracker gets its fit and its first job; every page gets its picture. */
  private onPageReady(s: Session, d: LayoutDisplay, role: OverlayRole): void {
    s.ready.add(d.id);
    s.drawn.delete(d.id);
    this.deps.log.info("gaze_page_ready", { role });
    if (role === "tracker") {
      s.overlays.get(d.id)?.send("cursor:init", { calibration: this.savedFit(s.layout)?.fit ?? null, mic: !this.deps.aimTest && !this.external });
      this.commandPage(s);
    }
    this.redraw(s);
  }

  /** Calibration and re-centre are run by the tracker page; this asks for whichever the state has just entered. */
  private commandPage(s: Session): void {
    const primary = primaryOf(s.layout);
    const tracker = s.ready.has(primary.id) ? s.overlays.get(primary.id) : undefined;
    if (!tracker) return;
    if (this.state.mode === "calibrating") tracker.send("cursor:calibrate", { dots: calibrationDots(s.layout) });
    else if (this.state.mode === "recentring") tracker.send("cursor:recentre", { centre: roundPoint(centre(primary.phys)) });
  }

  private onPoint(s: Session, at: Point | null): void {
    if (this.state.mode !== "on") return;
    if (at === null) {
      s.noFace = true;
      // No face frames means no moves, so nothing would notice the hand take the mouse: look for it.
      this.watchHand(s);
      this.redraw(s);
      return;
    }
    s.noFace = false;
    const p = clampToLayout(s.layout, at);
    s.gaze = p;
    this.lookUp(s, p);
    const cue = this.state.cue;
    if (cue && !s.hand.holding) {
      // A waiting click keeps the pointer on its anchor, however the head wobbles; only a gaze point well away cancels it.
      this.moveTo(s, this.cueLockTarget(s, cue.anchor));
      this.dispatch({ type: "pointer", at: p, source: "gaze" });
      return;
    }
    s.snapped = s.dwell.choose(s.items, p, s.snapped, this.deps.now(), SNAP_RADIUS_PX, SNAP_HYSTERESIS, SNAP_HOLD_PX, SNAP_DWELL_MS);
    // UI Automation reports a button's whole rectangle, even the part off the screen: its centre may be off every display.
    const target = roundPoint(clampToLayout(s.layout, pointerTarget(s.snapped, p)));
    this.remember(s, target);
    this.moveTo(s, target);
    // A waiting click that the hand has taken the mouse from is judged by the mouse's position, the rest by the gaze point.
    this.dispatch(s.hand.holding ? { type: "pointer", at: s.hand.pointer() ?? target, source: "hand" } : { type: "pointer", at: p, source: "gaze" });
  }

  private cueLockTarget(s: Session, anchor: Rect): Point {
    return roundPoint(clampToLayout(s.layout, centre(anchor)));
  }

  /** Keeps the last POINTER_HISTORY_MS of pointer targets, so a command can act where the pointer was before the phrase began. */
  private remember(s: Session, target: Point): void {
    const now = this.deps.now();
    s.history.push({ t: now, target, snapped: s.snapped });
    let stale = 0;
    while (stale < s.history.length - 1 && now - s.history[stale]!.t > POINTER_HISTORY_MS) stale++;
    if (stale > 0) s.history.splice(0, stale);
  }

  /** The pointer as it was at time `t`: the latest entry at or before it, else the oldest kept. Null before the first frame. */
  private pointerAt(s: Session, t: number): { target: Point; snapped: Clickable | null } | null {
    let found: { target: Point; snapped: Clickable | null } | null = null;
    for (const entry of s.history) {
      if (entry.t > t) break;
      found = entry;
    }
    return found ?? s.history[0] ?? null;
  }

  /** At most UIA_RATE_HZ lookups a second, one at a time, and only once the gaze point has moved (or LOOKUP_REFRESH_MS has passed). */
  private lookUp(s: Session, p: Point): void {
    const now = this.deps.now();
    if (!s.helperReady || s.lookup.busy || now - s.lookup.lastAt < MS_PER_SECOND / UIA_RATE_HZ) return;
    // A still gaze repeats the lookup after LOOKUP_REFRESH_MS, since the screen under it may have changed.
    if (s.lookup.at && now - s.lookup.lastAt < LOOKUP_REFRESH_MS && Math.hypot(p.x - s.lookup.at.x, p.y - s.lookup.at.y) < NEAR_MOVE_PX) return;
    const at = roundPoint(p);
    s.lookup.busy = true;
    s.lookup.lastAt = now;
    s.helper.near(at, SNAP_RADIUS_PX).then(
      ({ items, ms }) =>
        this.whenCurrent(s, () => {
          s.lookup.busy = false;
          s.lookup.at = at;
          s.items = items;
          s.stats.lookups++;
          s.stats.lookupMsTotal += ms;
          s.stats.lookupMsMax = Math.max(s.stats.lookupMsMax, ms);
        }),
      (err: unknown) =>
        this.whenCurrent(s, () => {
          s.lookup.busy = false;
          // The pointer keeps following the head, just without snapping; a dead helper is reported by its exit.
          if (s.stats.lookupFailures++ === 0) this.deps.log.warn("gaze_lookup_failed", { error: this.scrub(err) });
        }),
    );
  }

  /** One move in flight at a time; a newer target waits and replaces any older one still waiting. */
  private moveTo(s: Session, target: Point, done?: () => void): void {
    if (!s.helperReady) {
      done?.();
      return;
    }
    if (done) s.move.after.push(done);
    if (s.move.busy) {
      s.move.pending = target;
      return;
    }
    s.move.busy = true;
    const step = s.hand.next(target, this.deps.now());
    const request = step.kind === "move" ? s.helper.move(step.to, step.expect) : s.helper.pos();
    request.then(
      (reply) => this.whenCurrent(s, () => this.onMoved(s, step, reply)),
      (err: unknown) =>
        this.whenCurrent(s, () => {
          s.move.busy = false;
          s.move.pending = null;
          this.flushAfter(s);
          // A UAC prompt or another secure desktop: nothing can move the pointer there for now. Not fatal.
          if (err instanceof HelperError && err.reason === "blocked") {
            if (s.stats.blockedMoves++ === 0) this.deps.log.warn("gaze_move_blocked", {});
            return;
          }
          this.deps.log.error("gaze_helper_failed", { stage: "move", error: this.scrub(err) });
          this.dispatch({ type: "fatalError", error: HELPER_FAILED });
        }),
    );
  }

  private onMoved(s: Session, step: HandStep, reply: PointerReply): void {
    const wasHolding = s.hand.holding;
    s.hand.onReply(step, reply, this.deps.now());
    s.move.busy = false;
    if (s.hand.holding !== wasHolding) {
      if (s.hand.holding) s.stats.handTakeovers++;
      this.deps.log.info("gaze_hand", { holding: s.hand.holding });
    }
    // While the hand holds the mouse, where it is decides whether a waiting click still holds.
    if (s.hand.holding) this.dispatch({ type: "pointer", at: reply.at, source: "hand" });
    const next = s.move.pending;
    s.move.pending = null;
    if (next && this.session === s) this.moveTo(s, next);
    else this.flushAfter(s);
  }

  private flushAfter(s: Session): void {
    const waiting = s.move.after;
    s.move.after = [];
    for (const fn of waiting) fn();
  }

  /**
   * Asks the helper where the pointer is, through a guarded move to where gaze last put it: if the hand has moved it, the helper
   * refuses, the guard sees the takeover and a waiting click is cancelled. (`pos` alone would always read as the hand holding.)
   */
  private watchHand(s: Session, done?: () => void): void {
    const at = s.hand.pointer();
    if (!at) {
      done?.();
      return;
    }
    this.moveTo(s, at, done);
  }

  private onKeyword(s: Session, keyword: KeywordName): void {
    // What the user says while the launcher bar shows is meant for the bar.
    if (this.deps.barVisible()) {
      this.deps.log.info("gaze_keyword_ignored", { reason: "bar" });
      return;
    }
    this.commandNow(s, CURSOR_KEYWORDS[keyword]);
  }

  /** A command acts at the pointer: where gaze put it (the snapped item, or the gaze point), or where the hand left it. */
  private commandNow(s: Session, command: CursorCommand): void {
    this.issue(s, command, null);
  }

  /** `past`: where the pointer was before the phrase began (external commands); null: where it is now. False when there is no pointer. */
  private issue(s: Session, command: CursorCommand, past: { target: Point; snapped: Clickable | null } | null): boolean {
    const now = past ? { pointer: past.target, snapped: past.snapped } : { pointer: s.snapped ? centre(s.snapped.rect) : s.gaze, snapped: s.snapped };
    const pointer = s.hand.holding ? s.hand.pointer() : now.pointer;
    if (!pointer) {
      this.deps.log.info("gaze_command_ignored", { command, reason: "no_pointer" });
      return false;
    }
    const snapped = s.hand.holding ? null : (now.snapped?.rect ?? null);
    this.dispatch({ type: "command", command, anchor: cueAnchor(snapped, pointer, CUE_BOX_PX) });
    // The cue holds the pointer on its anchor from this moment, not from the next frame.
    const cue = this.state.cue;
    if (cue && !s.hand.holding) this.moveTo(s, this.cueLockTarget(s, cue.anchor));
    return true;
  }

  private showCue(anchor: Rect, ms: number): void {
    const s = this.session;
    if (!s) return;
    s.cancelCueTimer?.();
    s.cue = { anchor, ms, id: ++this.cueIds };
    // Before the click, make sure the hand has not taken the mouse while no face frames were arriving.
    s.cancelCueTimer = this.deps.after(ms, () => this.whenCurrent(s, () => this.watchHand(s, () => this.whenCurrent(s, () => this.dispatch({ type: "cueDue" })))));
  }

  private hideCue(): void {
    const s = this.session;
    if (!s) return;
    s.cancelCueTimer?.();
    s.cancelCueTimer = null;
    s.cue = null;
  }

  private act(command: CursorCommand): void {
    const s = this.session;
    if (!s) return;
    // The bar can open while the cue shows; what happens then is meant for the bar, so nothing is clicked.
    if (!this.deps.aimTest && this.deps.barVisible()) {
      this.dispatch({ type: "actionResult", ok: false, reason: "cancelled" });
      return;
    }
    s.aim?.acted();
    s.helper.act(helperAction(command)).then(
      (reply) =>
        this.whenCurrent(s, () => {
          // The screen has probably changed (a scroll, a dialog): what was found under the gaze is stale.
          s.lookup.at = null;
          s.items = [];
          s.snapped = null;
          s.dwell.reset();
          this.dispatch(reply.ok ? { type: "actionResult", ok: true } : { type: "actionResult", ok: false, reason: reply.reason === "elevated" ? "elevated" : "failed" });
        }),
      (err: unknown) =>
        this.whenCurrent(s, () => {
          this.deps.log.error("gaze_helper_failed", { stage: "act", error: this.scrub(err) });
          this.dispatch({ type: "actionResult", ok: false, reason: "failed" });
        }),
    );
  }

  private showMessage(text: string): void {
    const s = this.session;
    if (!s) {
      // Gaze has just turned off with an error and the overlays are gone: say why in the tray.
      this.deps.log.info("gaze_notified", { message: text });
      this.deps.notify(text);
      return;
    }
    if (s.ready.size === 0) {
      // No page is up yet: the log is the only place left to say it.
      this.deps.log.warn("gaze_message_unshown", { message: text });
      return;
    }
    s.message = { text, until: this.deps.now() + PILL_MESSAGE_MS };
  }

  private onTick(s: Session): void {
    if (s.message && this.deps.now() >= s.message.until) s.message = null;
    this.watchHand(s);
    this.dispatch({ type: "tick" });
  }

  private pillText(s: Session): string | null {
    if (s.message) return s.message.text;
    switch (this.state.mode) {
      case "calibrating":
        return calibratePill(calibrationDots(s.layout).length);
      case "recentring":
        return RECENTRE_PILL;
      case "on":
        if (s.noFace) return NO_FACE_PILL;
        if (this.deps.aimTest) return `Aim test · Esc or ${prettyHotkey(this.deps.hotkey)} to end`;
        if (this.external) return externalPill(this.deps.hotkey);
        return s.listening ? onPill(this.deps.hotkey) : DOWNLOADING_PILL;
      case "off":
        return null;
    }
  }

  /** The pill goes on the display the user is looking at: the pointer's while on, the dot's while calibrating. */
  private pillDisplay(s: Session): number {
    const at = this.state.mode === "on" ? (s.hand.pointer() ?? s.gaze) : s.dot;
    return (at && displayAt(s.layout, at)?.id) ?? primaryOf(s.layout).id;
  }

  /** Sends each ready display its picture, when it changed: the snap ring, the cue, the dot and the pill. */
  private redraw(s: Session): void {
    if (this.session !== s) return;
    const pill = this.pillText(s);
    const pillOn = this.pillDisplay(s);
    const on = this.state.mode === "on";
    for (const d of s.layout) {
      const overlay = s.overlays.get(d.id);
      if (!overlay || !s.ready.has(d.id)) continue;
      const here = (p: Point | null): p is Point => p !== null && displayAt(s.layout, p)?.id === d.id;
      const snapped = on && !s.hand.holding ? s.snapped : null;
      const payload: DrawPayload = {
        ring: snapped && here(centre(snapped.rect)) ? rectToLocal(d, snapped.rect) : null,
        cue: s.cue && here(centre(s.cue.anchor)) ? { rect: rectToLocal(d, s.cue.anchor), ms: s.cue.ms, id: s.cue.id } : null,
        dot: here(s.dot) ? toLocal(d, s.dot) : null,
        pill: pillOn === d.id ? pill : null,
      };
      const key = JSON.stringify(payload);
      if (s.drawn.get(d.id) === key) continue;
      s.drawn.set(d.id, key);
      overlay.send("cursor:draw", payload);
    }
  }

  private save(cal: CursorCalibration): void {
    this.calibration = cal;
    try {
      this.deps.saveCalibration(cal);
    } catch (err) {
      // Still used for this session; the next activation calibrates again.
      this.deps.log.error("gaze_calibration_save_failed", { error: this.scrub(err) });
    }
  }
}
