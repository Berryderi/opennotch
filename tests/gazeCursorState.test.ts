import { describe, expect, it } from "vitest";
import { cursorStep, DISPLAYS_CHANGED, initialCursorState, type CursorState, type CursorStepOpts } from "../src/core/gaze/cursorState";

const OPTS: CursorStepOpts = { idleMs: 120_000, cueMs: 500, cueMarginPx: 8, cueEscapePx: 160, hasCalibration: true, listening: true };
const ANCHOR = { x: 100, y: 100, w: 24, h: 24 };
const ON: CursorState = { mode: "on", idleSince: 0, cue: null, acting: null };
const GAZE_ON = { type: "log", event: "gaze_on", fields: { mode: "cursor" } };
const kinds = (effects: { type: string }[]): string[] => effects.map((e) => e.type);

describe("turning on and off", () => {
  it("starts re-centring when a saved fit fits the displays, else calibrating", () => {
    const r = cursorStep(initialCursorState(), { type: "toggle" }, 0, OPTS);
    expect(r.state.mode).toBe("recentring");
    expect(r.effects).toEqual([{ type: "startSensors" }, GAZE_ON]);
    expect(cursorStep(initialCursorState(), { type: "toggle" }, 0, { ...OPTS, hasCalibration: false }).state.mode).toBe("calibrating");
  });

  it("turns off on the hotkey from any mode", () => {
    for (const mode of ["calibrating", "recentring", "on"] as const) {
      const r = cursorStep({ ...ON, mode }, { type: "toggle" }, 5, OPTS);
      expect(r.state).toEqual(initialCursorState());
      expect(r.effects).toEqual([{ type: "stopSensors" }, { type: "log", event: "gaze_off", fields: { reason: "toggle" } }]);
    }
  });

  it("goes calibrating → re-centring → on, with the idle clock only once the listener is ready", () => {
    const cal = cursorStep({ ...initialCursorState(), mode: "calibrating" }, { type: "calibrated", ok: true }, 1, OPTS);
    expect(cal.state.mode).toBe("recentring");
    const on = cursorStep(cal.state, { type: "recentred" }, 2, { ...OPTS, listening: false });
    expect(on.state).toEqual({ mode: "on", idleSince: null, cue: null, acting: null });
    expect(cursorStep(on.state, { type: "listening" }, 3, OPTS).state.idleSince).toBe(3);
    expect(cursorStep(cal.state, { type: "recentred" }, 2, OPTS).state.idleSince).toBe(2);
  });

  it("turns off with the page's message when calibration fails", () => {
    const r = cursorStep({ ...initialCursorState(), mode: "calibrating" }, { type: "calibrated", ok: false, error: "No face" }, 1, OPTS);
    expect(r.state.mode).toBe("off");
    expect(r.effects).toEqual([{ type: "stopSensors" }, { type: "log", event: "gaze_off", fields: { reason: "error" } }, { type: "showPill", kind: "error", message: "No face" }]);
  });

  it("recalibrates from off (starting the sensors) or from on (dropping a waiting click)", () => {
    expect(cursorStep(initialCursorState(), { type: "recalibrate" }, 0, OPTS)).toEqual({ state: { ...initialCursorState(), mode: "calibrating" }, effects: [{ type: "startSensors" }, GAZE_ON] });
    const waiting: CursorState = { ...ON, cue: { command: "click", anchor: ANCHOR, due: 500 } };
    expect(cursorStep(waiting, { type: "recalibrate" }, 0, OPTS)).toEqual({ state: { ...initialCursorState(), mode: "calibrating" }, effects: [{ type: "hideCue" }] });
  });
});

describe("commands", () => {
  it("a click waits on the cue, and restarts the idle clock", () => {
    const r = cursorStep(ON, { type: "command", command: "click", anchor: ANCHOR }, 1000, OPTS);
    expect(r.state).toEqual({ mode: "on", idleSince: 1000, cue: { command: "click", anchor: ANCHOR, due: 1500 }, acting: null });
    expect(r.effects).toEqual([{ type: "log", event: "gaze_command", fields: { command: "click" } }, { type: "showCue", anchor: ANCHOR, ms: 500 }]);
  });

  it("clicks when the cue runs out, not before", () => {
    const waiting: CursorState = { ...ON, cue: { command: "double", anchor: ANCHOR, due: 1500 } };
    expect(cursorStep(waiting, { type: "cueDue" }, 1499, OPTS).effects).toEqual([]);
    const r = cursorStep(waiting, { type: "cueDue" }, 1500, OPTS);
    expect(r.state).toEqual({ ...ON, acting: "double" });
    expect(r.effects).toEqual([{ type: "hideCue" }, { type: "act", command: "double" }]);
  });

  it("keeps the cue while the gaze point wobbles near the target, and cancels the click once it is CUE_ESCAPE_PX away", () => {
    const waiting: CursorState = { ...ON, cue: { command: "right", anchor: ANCHOR, due: 1500 } };
    // 8 px was the old rule; a wobble of 100 px (or the explicit gaze source) no longer cancels
    expect(cursorStep(waiting, { type: "pointer", at: { x: 140, y: 110 } }, 1100, OPTS).effects).toEqual([]);
    expect(cursorStep(waiting, { type: "pointer", at: { x: 224, y: 124 }, source: "gaze" }, 1100, OPTS).effects).toEqual([]);
    const r = cursorStep(waiting, { type: "pointer", at: { x: 285, y: 110 } }, 1100, OPTS);
    expect(r.state.cue).toBeNull();
    expect(r.effects).toEqual([
      { type: "hideCue" },
      { type: "showPill", kind: "cancelled" },
      { type: "log", event: "gaze_action", fields: { command: "right", ok: false, reason: "cancelled" } },
    ]);
  });

  it("cancels a waiting click when the hand moves the mouse more than the cue margin off the target", () => {
    const waiting: CursorState = { ...ON, cue: { command: "click", anchor: ANCHOR, due: 1500 } };
    expect(cursorStep(waiting, { type: "pointer", at: { x: 130, y: 110 }, source: "hand" }, 1100, OPTS).effects).toEqual([]);
    const r = cursorStep(waiting, { type: "pointer", at: { x: 140, y: 110 }, source: "hand" }, 1100, OPTS);
    expect(r.state.cue).toBeNull();
    expect(kinds(r.effects)).toEqual(["hideCue", "showPill", "log"]);
  });

  it("cancelCue (a spoken cancel) drops a waiting click, and does nothing without one", () => {
    const waiting: CursorState = { ...ON, cue: { command: "click", anchor: ANCHOR, due: 1500 } };
    const r = cursorStep(waiting, { type: "cancelCue" }, 1100, OPTS);
    expect(r.state.cue).toBeNull();
    expect(r.effects).toEqual([
      { type: "hideCue" },
      { type: "showPill", kind: "cancelled" },
      { type: "log", event: "gaze_action", fields: { command: "click", ok: false, reason: "cancelled" } },
    ]);
    expect(cursorStep(ON, { type: "cancelCue" }, 1100, OPTS)).toEqual({ state: ON, effects: [] });
  });

  it("scrolls at once, replacing a click still waiting on its cue", () => {
    const waiting: CursorState = { ...ON, cue: { command: "click", anchor: ANCHOR, due: 1500 } };
    const r = cursorStep(waiting, { type: "command", command: "scrollDown", anchor: ANCHOR }, 1000, OPTS);
    expect(r.state).toEqual({ mode: "on", idleSince: 1000, cue: null, acting: "scrollDown" });
    expect(kinds(r.effects)).toEqual(["log", "log", "hideCue", "act"]);
  });

  it("a new click replaces one still waiting", () => {
    const waiting: CursorState = { ...ON, cue: { command: "click", anchor: ANCHOR, due: 1500 } };
    const other = { x: 300, y: 300, w: 48, h: 48 };
    const r = cursorStep(waiting, { type: "command", command: "right", anchor: other }, 1200, OPTS);
    expect(r.state.cue).toEqual({ command: "right", anchor: other, due: 1700 });
    expect(r.effects).toContainEqual({ type: "log", event: "gaze_action", fields: { command: "click", ok: false, reason: "replaced" } });
    expect(r.effects).toContainEqual({ type: "showCue", anchor: other, ms: 500 });
  });

  it("ignores a command while an action is out, but counts it as use", () => {
    const r = cursorStep({ ...ON, acting: "click" }, { type: "command", command: "scrollUp", anchor: ANCHOR }, 900, OPTS);
    expect(r.state).toEqual({ ...ON, idleSince: 900, acting: "click" });
    expect(r.effects).toEqual([
      { type: "log", event: "gaze_command", fields: { command: "scrollUp" } },
      { type: "log", event: "gaze_command_ignored", fields: { command: "scrollUp", reason: "busy" } },
    ]);
  });

  it("ignores commands unless on", () => {
    for (const mode of ["off", "calibrating", "recentring"] as const) {
      expect(cursorStep({ ...initialCursorState(), mode }, { type: "command", command: "click", anchor: ANCHOR }, 0, OPTS).effects).toEqual([]);
    }
  });
});

describe("action results", () => {
  it("stays on after an action", () => {
    const r = cursorStep({ ...ON, acting: "click" }, { type: "actionResult", ok: true }, 0, OPTS);
    expect(r.state).toEqual(ON);
    expect(r.effects).toEqual([{ type: "log", event: "gaze_action", fields: { command: "click", ok: true } }]);
  });

  it("says so when an admin window refused it, or it failed", () => {
    expect(cursorStep({ ...ON, acting: "click" }, { type: "actionResult", ok: false, reason: "elevated" }, 0, OPTS).effects).toContainEqual({ type: "showPill", kind: "elevated" });
    expect(cursorStep({ ...ON, acting: "click" }, { type: "actionResult", ok: false, reason: "failed" }, 0, OPTS).effects).toContainEqual({ type: "showPill", kind: "failed" });
  });

  it("ignores a result nothing is waiting for", () => {
    expect(cursorStep(ON, { type: "actionResult", ok: true }, 0, OPTS).effects).toEqual([]);
  });
});

describe("turning itself off", () => {
  it("after idleMs without a command, but never mid-click or before the listener is ready", () => {
    expect(cursorStep(ON, { type: "tick" }, 119_999, OPTS).state.mode).toBe("on");
    expect(cursorStep(ON, { type: "tick" }, 120_000, OPTS).effects).toEqual([{ type: "stopSensors" }, { type: "log", event: "gaze_off", fields: { reason: "idle" } }]);
    expect(cursorStep({ ...ON, cue: { command: "click", anchor: ANCHOR, due: 1 } }, { type: "tick" }, 200_000, OPTS).state.mode).toBe("on");
    expect(cursorStep({ ...ON, acting: "click" }, { type: "tick" }, 200_000, OPTS).state.mode).toBe("on");
    expect(cursorStep({ ...ON, idleSince: null }, { type: "tick" }, 200_000, OPTS).state.mode).toBe("on");
  });

  it("when the session locks", () => {
    expect(cursorStep(ON, { type: "locked" }, 0, OPTS).effects).toEqual([{ type: "stopSensors" }, { type: "log", event: "gaze_off", fields: { reason: "locked" } }]);
    expect(cursorStep(initialCursorState(), { type: "locked" }, 0, OPTS).effects).toEqual([]);
  });

  it("when the screens change, saying why", () => {
    expect(cursorStep(ON, { type: "displaysChanged" }, 0, OPTS).effects).toEqual([
      { type: "stopSensors" },
      { type: "log", event: "gaze_off", fields: { reason: "displays" } },
      { type: "showPill", kind: "error", message: DISPLAYS_CHANGED },
    ]);
  });

  it("on a fatal error, with its message; not when already off", () => {
    expect(cursorStep(ON, { type: "fatalError", error: "The pointer helper stopped." }, 0, OPTS).effects).toContainEqual({ type: "showPill", kind: "error", message: "The pointer helper stopped." });
    expect(cursorStep(initialCursorState(), { type: "fatalError", error: "x" }, 0, OPTS).effects).toEqual([]);
  });
});
