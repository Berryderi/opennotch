// Pure state machine for gaze cursor mode: off -> calibrating (first use) -> recentring -> on -> off. Unlike icon
// mode (state.ts), an action doesn't turn gaze off: every command restarts the idle clock, a click first waits on
// the "clicking…" cue (which moving the pointer off the target cancels), and the session locking or the screens
// changing turn it off. No electron or node imports and no timers: the controller (src/gaze/cursorController.ts)
// drives it with events and `now`, and performs the effects it returns.
import { isClickCommand, type ClickCommand, type CursorCommand } from "../screen/commands";
import { cueHolds } from "./cue";
import type { Rect } from "../screen/displays";
import type { Point } from "./pointer";

export type CursorMode = "off" | "calibrating" | "recentring" | "on";
export type OffReason = "toggle" | "idle" | "error" | "locked" | "displays";

export interface CursorState {
  mode: CursorMode;
  /** When the idle clock last (re)started; null outside "on", and in "on" until the keyword listener is ready. */
  idleSince: number | null;
  /** A click waiting on its cue: done at `due` unless the pointer leaves `anchor` first. */
  cue: { command: ClickCommand; anchor: Rect; due: number } | null;
  /** An action sent to the pointer helper that hasn't come back; commands wait for it. */
  acting: CursorCommand | null;
}

export type CursorEvent =
  | { type: "toggle" }
  | { type: "recalibrate" }
  | { type: "calibrated"; ok: true }
  | { type: "calibrated"; ok: false; error: string }
  | { type: "recentred" }
  /** The keyword listener is ready: commands can be heard from now on. */
  | { type: "listening" }
  /** A voice command (or the aim test's Space). `anchor`: what a click's cue sits on. */
  | { type: "command"; command: CursorCommand; anchor: Rect }
  /**
   * Where the pointer is now. "gaze" (the default): the gaze point, which a waiting click tolerates until it is
   * `cueEscapePx` from the anchor. "hand": the mouse, where the hand holds it, which cancels past `cueMarginPx`.
   */
  | { type: "pointer"; at: Point; source?: "gaze" | "hand" }
  /** A spoken "cancel": drops a click that is waiting on its cue. */
  | { type: "cancelCue" }
  /** The cue's timer ran out. */
  | { type: "cueDue" }
  | { type: "actionResult"; ok: true }
  /** `cancelled`: the click was dropped before it was sent (the launcher bar opened during the cue). */
  | { type: "actionResult"; ok: false; reason: "elevated" | "failed" | "cancelled" }
  | { type: "tick" }
  | { type: "locked" }
  | { type: "displaysChanged" }
  | { type: "fatalError"; error: string };

export type CursorEffect =
  | { type: "startSensors" }
  | { type: "stopSensors" }
  /** Show the cue on `anchor` and come back with cueDue after `ms`; replaces any cue already showing. */
  | { type: "showCue"; anchor: Rect; ms: number }
  | { type: "hideCue" }
  | { type: "act"; command: CursorCommand }
  | { type: "showPill"; kind: "cancelled" | "elevated" | "failed" }
  | { type: "showPill"; kind: "error"; message: string }
  | { type: "log"; event: string; fields: Record<string, unknown> };

export interface CursorStepOpts {
  /** `gazeIdleMs`: how long "on" waits for a command before turning off by itself. */
  idleMs: number;
  /** CLICK_CUE_MS. */
  cueMs: number;
  /** CUE_MARGIN_PX: how far the hand-held mouse may stray from the cue's anchor. */
  cueMarginPx: number;
  /** CUE_ESCAPE_PX: how far the gaze point may stray from the cue's anchor. */
  cueEscapePx: number;
  /** A saved calibration fits the current displays (the caller decides). */
  hasCalibration: boolean;
  /** The keyword listener is ready; until then "on" has no idle clock. */
  listening: boolean;
}

export interface CursorStepResult {
  state: CursorState;
  effects: CursorEffect[];
}

/** Said in the tray when the screens change under a running session (its overlays are gone by then). */
export const DISPLAYS_CHANGED = "The screens changed, so gaze turned off.";

export const initialCursorState = (): CursorState => ({ mode: "off", idleSince: null, cue: null, acting: null });

const log = (event: string, fields: Record<string, unknown>): CursorEffect => ({ type: "log", event, fields });
const gazeOn = log("gaze_on", { mode: "cursor" });
const unchanged = (state: CursorState): CursorStepResult => ({ state, effects: [] });

function off(reason: OffReason, ...extra: CursorEffect[]): CursorStepResult {
  return { state: initialCursorState(), effects: [{ type: "stopSensors" }, log("gaze_off", { reason }), ...extra] };
}

function onToggle(state: CursorState, opts: CursorStepOpts): CursorStepResult {
  if (state.mode !== "off") return off("toggle");
  return { state: { ...initialCursorState(), mode: opts.hasCalibration ? "recentring" : "calibrating" }, effects: [{ type: "startSensors" }, gazeOn] };
}

function onRecalibrate(state: CursorState): CursorStepResult {
  const calibrating: CursorState = { ...initialCursorState(), mode: "calibrating" };
  if (state.mode === "off") return { state: calibrating, effects: [{ type: "startSensors" }, gazeOn] };
  return { state: calibrating, effects: state.cue ? [{ type: "hideCue" }] : [] };
}

function onCalibrated(state: CursorState, event: Extract<CursorEvent, { type: "calibrated" }>): CursorStepResult {
  if (state.mode !== "calibrating") return unchanged(state);
  if (event.ok) return { state: { ...state, mode: "recentring" }, effects: [] };
  return off("error", { type: "showPill", kind: "error", message: event.error });
}

function onRecentred(state: CursorState, now: number, opts: CursorStepOpts): CursorStepResult {
  if (state.mode !== "recentring") return unchanged(state);
  return { state: { ...state, mode: "on", idleSince: opts.listening ? now : null }, effects: [] };
}

function onListening(state: CursorState, now: number): CursorStepResult {
  if (state.mode !== "on") return unchanged(state);
  return { state: { ...state, idleSince: now }, effects: [] };
}

function onCommand(state: CursorState, event: Extract<CursorEvent, { type: "command" }>, now: number, opts: CursorStepOpts): CursorStepResult {
  if (state.mode !== "on") return unchanged(state);
  // Every command heard counts as use, even one that has to be ignored.
  const used: CursorState = { ...state, idleSince: state.idleSince === null ? null : now };
  const heard = log("gaze_command", { command: event.command });
  if (state.acting) return { state: used, effects: [heard, log("gaze_command_ignored", { command: event.command, reason: "busy" })] };
  const replaced: CursorEffect[] = state.cue ? [log("gaze_action", { command: state.cue.command, ok: false, reason: "replaced" })] : [];
  if (isClickCommand(event.command)) {
    const cue = { command: event.command, anchor: event.anchor, due: now + opts.cueMs };
    return { state: { ...used, cue }, effects: [heard, ...replaced, { type: "showCue", anchor: event.anchor, ms: opts.cueMs }] };
  }
  const hide: CursorEffect[] = state.cue ? [{ type: "hideCue" }] : [];
  return { state: { ...used, cue: null, acting: event.command }, effects: [heard, ...replaced, ...hide, { type: "act", command: event.command }] };
}

function cancelCue(state: CursorState): CursorStepResult {
  if (!state.cue) return unchanged(state);
  return {
    state: { ...state, cue: null },
    effects: [{ type: "hideCue" }, { type: "showPill", kind: "cancelled" }, log("gaze_action", { command: state.cue.command, ok: false, reason: "cancelled" })],
  };
}

// The controller holds the pointer on the anchor while a cue shows, so head wobble cannot move it: only a gaze point
// well away (cueEscapePx), or the hand taking the mouse (cueMarginPx), cancels.
function onPointer(state: CursorState, at: Point, source: "gaze" | "hand", opts: CursorStepOpts): CursorStepResult {
  if (!state.cue || cueHolds(state.cue.anchor, at, source === "hand" ? opts.cueMarginPx : opts.cueEscapePx)) return unchanged(state);
  return cancelCue(state);
}

function onCueDue(state: CursorState, now: number): CursorStepResult {
  // A stale timer (the cue was replaced) fires before the new cue's time: nothing to do yet.
  if (state.mode !== "on" || !state.cue || now < state.cue.due) return unchanged(state);
  return { state: { ...state, cue: null, acting: state.cue.command }, effects: [{ type: "hideCue" }, { type: "act", command: state.cue.command }] };
}

function onActionResult(state: CursorState, event: Extract<CursorEvent, { type: "actionResult" }>): CursorStepResult {
  if (!state.acting) return unchanged(state);
  const command = state.acting;
  const next: CursorState = { ...state, acting: null };
  if (event.ok) return { state: next, effects: [log("gaze_action", { command, ok: true })] };
  return { state: next, effects: [log("gaze_action", { command, ok: false, reason: event.reason }), { type: "showPill", kind: event.reason }] };
}

function onTick(state: CursorState, now: number, opts: CursorStepOpts): CursorStepResult {
  if (state.mode !== "on" || state.idleSince === null || state.cue || state.acting) return unchanged(state);
  return now - state.idleSince < opts.idleMs ? unchanged(state) : off("idle");
}

/** Advances the machine by one event. Events that make no sense in the current mode are ignored (no effects, never throws). */
export function cursorStep(state: CursorState, event: CursorEvent, now: number, opts: CursorStepOpts): CursorStepResult {
  switch (event.type) {
    case "toggle":
      return onToggle(state, opts);
    case "recalibrate":
      return onRecalibrate(state);
    case "calibrated":
      return onCalibrated(state, event);
    case "recentred":
      return onRecentred(state, now, opts);
    case "listening":
      return onListening(state, now);
    case "command":
      return onCommand(state, event, now, opts);
    case "pointer":
      return onPointer(state, event.at, event.source ?? "gaze", opts);
    case "cancelCue":
      return state.mode === "on" ? cancelCue(state) : unchanged(state);
    case "cueDue":
      return onCueDue(state, now);
    case "actionResult":
      return onActionResult(state, event);
    case "tick":
      return onTick(state, now, opts);
    case "locked":
      return state.mode === "off" ? unchanged(state) : off("locked");
    case "displaysChanged":
      return state.mode === "off" ? unchanged(state) : off("displays", { type: "showPill", kind: "error", message: DISPLAYS_CHANGED });
    case "fatalError":
      return state.mode === "off" ? unchanged(state) : off("error", { type: "showPill", kind: "error", message: event.error });
  }
}
