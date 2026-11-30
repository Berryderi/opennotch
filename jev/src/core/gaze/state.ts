// Pure state machine for gaze mode (Ctrl+Alt+G): off -> calibrating (first use) -> recentring -> on
// -> opening -> off. No electron or node imports, no timers inside: the caller (Task 8's controller)
// drives it with events and `now`, and performs the returned effects (start/stop the camera and mic,
// open an icon, show a pill, log).

/** Nothing is highlighted while there is no face, or the pointer is off every icon. */
export type GazeMode = "off" | "calibrating" | "recentring" | "on" | "opening";

export interface GazeState {
  mode: GazeMode;
  /** The highlighted icon's full path, or null for "nothing highlighted". Only meaningful in "on"/"opening". */
  highlight: string | null;
  /**
   * `now` the idle clock last (re)started; null outside "on", and in "on" until the keyword listener is
   * ready (its model may still be downloading). A tick times out when `now - idleSince >= idleMs`.
   */
  idleSince: number | null;
  /** The path being opened; set on entering "opening", used to log the result once it comes back. */
  openingPath: string | null;
}

export type GazeEvent =
  | { type: "toggle" }
  | { type: "recalibrate" }
  | { type: "calibrated"; ok: true }
  | { type: "calibrated"; ok: false; error: string }
  | { type: "recentred" }
  | { type: "highlight"; path: string | null }
  | { type: "keyword" }
  | { type: "openResult"; ok: true }
  | { type: "openResult"; ok: false; error: string }
  | { type: "tick" }
  /** The keyword listener is ready: "open it" can be heard from now on. */
  | { type: "listening" }
  /** The session locked (Win+L): the camera must not keep running behind the lock screen. */
  | { type: "locked" }
  | { type: "fatalError"; error: string };

export type GazeEffect =
  | { type: "startSensors" }
  | { type: "stopSensors" }
  | { type: "openIcon"; path: string }
  | { type: "showPill"; kind: "nothingHighlighted" }
  | { type: "showPill"; kind: "error"; message: string }
  | { type: "log"; event: string; fields: Record<string, unknown> };

export interface StepOpts {
  /** `gazeIdleMs`: how long "on" waits for a keyword before turning off by itself. */
  idleMs: number;
  /** Decided by the caller (a screen-size mismatch counts as "no calibration"). */
  hasCalibration: boolean;
  /** The keyword listener is ready. Until it is, "on" has no idle clock: nobody can say "open it" yet. */
  listening: boolean;
}

export interface StepResult {
  state: GazeState;
  effects: GazeEffect[];
}

export const initialGazeState = (): GazeState => ({ mode: "off", highlight: null, idleSince: null, openingPath: null });

/** "::{GUID}" is a virtual shell item; anything else is a real file, shortcut or folder path. */
function pathKind(path: string): "file" | "virtual" {
  return path.startsWith("::") ? "virtual" : "file";
}

const gazeOn: GazeEffect = { type: "log", event: "gaze_on", fields: {} };
const gazeOff = (reason: "toggle" | "idle" | "opened" | "error" | "locked"): GazeEffect => ({ type: "log", event: "gaze_off", fields: { reason } });

/** Turns off after a calibration failure or a fatal sensor error: same effects either way. */
function offWithError(error: string): StepResult {
  return {
    state: initialGazeState(),
    effects: [{ type: "stopSensors" }, gazeOff("error"), { type: "showPill", kind: "error", message: error }],
  };
}

function onToggle(state: GazeState, opts: StepOpts): StepResult {
  if (state.mode === "off") {
    const mode: GazeMode = opts.hasCalibration ? "recentring" : "calibrating";
    return { state: { ...initialGazeState(), mode }, effects: [{ type: "startSensors" }, gazeOn] };
  }
  return { state: initialGazeState(), effects: [{ type: "stopSensors" }, gazeOff("toggle")] };
}

function onRecalibrate(state: GazeState): StepResult {
  const calibrating: GazeState = { ...initialGazeState(), mode: "calibrating" };
  if (state.mode === "off") return { state: calibrating, effects: [{ type: "startSensors" }, gazeOn] };
  return { state: calibrating, effects: [] };
}

function onCalibrated(state: GazeState, event: Extract<GazeEvent, { type: "calibrated" }>): StepResult {
  if (state.mode !== "calibrating") return { state, effects: [] };
  if (event.ok) return { state: { ...state, mode: "recentring" }, effects: [] };
  return offWithError(event.error);
}

function onRecentred(state: GazeState, now: number, opts: StepOpts): StepResult {
  if (state.mode !== "recentring") return { state, effects: [] };
  // Starts "on" with no highlight: the live pointer hasn't reported anything since "on" began, so
  // any stray highlight from earlier modes (sensors run throughout calibrating/recentring) must not
  // carry over and be treated as a real target for an immediate keyword.
  return { state: { ...state, mode: "on", idleSince: opts.listening ? now : null, highlight: null }, effects: [] };
}

function onListening(state: GazeState, now: number): StepResult {
  if (state.mode !== "on") return { state, effects: [] };
  return { state: { ...state, idleSince: now }, effects: [] };
}

function onHighlight(state: GazeState, event: Extract<GazeEvent, { type: "highlight" }>): StepResult {
  if (state.mode !== "on" && state.mode !== "opening") return { state, effects: [] };
  return { state: { ...state, highlight: event.path }, effects: [] };
}

function onKeyword(state: GazeState, now: number): StepResult {
  if (state.mode !== "on") return { state, effects: [] };
  if (state.highlight === null) {
    return { state: { ...state, idleSince: now }, effects: [{ type: "showPill", kind: "nothingHighlighted" }] };
  }
  const path = state.highlight;
  return { state: { ...state, mode: "opening", openingPath: path, idleSince: now }, effects: [{ type: "openIcon", path }] };
}

function onOpenResult(state: GazeState, event: Extract<GazeEvent, { type: "openResult" }>, now: number): StepResult {
  if (state.mode !== "opening" || state.openingPath === null) return { state, effects: [] };
  const kind = pathKind(state.openingPath);
  if (event.ok) {
    return {
      state: initialGazeState(),
      effects: [{ type: "log", event: "gaze_open", fields: { ok: true, kind } }, { type: "stopSensors" }, gazeOff("opened")],
    };
  }
  return {
    state: { ...state, mode: "on", openingPath: null, idleSince: now },
    effects: [
      { type: "log", event: "gaze_open", fields: { ok: false, kind, error: event.error } },
      { type: "showPill", kind: "error", message: event.error },
    ],
  };
}

function onTick(state: GazeState, now: number, opts: StepOpts): StepResult {
  if (state.mode !== "on" || state.idleSince === null) return { state, effects: [] };
  if (now - state.idleSince < opts.idleMs) return { state, effects: [] };
  return { state: initialGazeState(), effects: [{ type: "stopSensors" }, gazeOff("idle")] };
}

function onLocked(state: GazeState): StepResult {
  if (state.mode === "off") return { state, effects: [] };
  return { state: initialGazeState(), effects: [{ type: "stopSensors" }, gazeOff("locked")] };
}

function onFatalError(state: GazeState, event: Extract<GazeEvent, { type: "fatalError" }>): StepResult {
  if (state.mode === "off") return { state, effects: [] };
  return offWithError(event.error);
}

/** Advances the machine by one event. Events that make no sense in the current mode are ignored (no effects, never throws). */
export function step(state: GazeState, event: GazeEvent, now: number, opts: StepOpts): StepResult {
  switch (event.type) {
    case "toggle":
      return onToggle(state, opts);
    case "recalibrate":
      return onRecalibrate(state);
    case "calibrated":
      return onCalibrated(state, event);
    case "recentred":
      return onRecentred(state, now, opts);
    case "highlight":
      return onHighlight(state, event);
    case "keyword":
      return onKeyword(state, now);
    case "openResult":
      return onOpenResult(state, event, now);
    case "tick":
      return onTick(state, now, opts);
    case "listening":
      return onListening(state, now);
    case "locked":
      return onLocked(state);
    case "fatalError":
      return onFatalError(state, event);
  }
}
