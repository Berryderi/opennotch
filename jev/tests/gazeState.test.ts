import { describe, expect, it } from "vitest";
import { initialGazeState, step, type GazeState, type StepOpts } from "../src/core/gaze/state";

const IDLE_MS = 30_000;

const opts = (hasCalibration: boolean, listening = true): StepOpts => ({ idleMs: IDLE_MS, hasCalibration, listening });

/** `on`, with a highlight and an idle clock started at `idleSince`. */
function onState(highlight: string | null, idleSince: number): GazeState {
  return { mode: "on", highlight, idleSince, openingPath: null };
}

describe("toggle", () => {
  it("off, no calibration: goes to calibrating, starts sensors, logs gaze_on", () => {
    const { state, effects } = step(initialGazeState(), { type: "toggle" }, 0, opts(false));
    expect(state).toEqual({ mode: "calibrating", highlight: null, idleSince: null, openingPath: null });
    expect(effects).toEqual([{ type: "startSensors" }, { type: "log", event: "gaze_on", fields: {} }]);
  });

  it("off, with calibration: goes straight to recentring, still starts sensors and logs gaze_on", () => {
    const { state, effects } = step(initialGazeState(), { type: "toggle" }, 0, opts(true));
    expect(state).toEqual({ mode: "recentring", highlight: null, idleSince: null, openingPath: null });
    expect(effects).toEqual([{ type: "startSensors" }, { type: "log", event: "gaze_on", fields: {} }]);
  });

  it("calibrating -> calibrated ok -> recentring -> recentred -> on", () => {
    const calibrating = step(initialGazeState(), { type: "toggle" }, 0, opts(false)).state;
    const recentring = step(calibrating, { type: "calibrated", ok: true }, 100, opts(false));
    expect(recentring.state.mode).toBe("recentring");
    expect(recentring.effects).toEqual([]);
    const on = step(recentring.state, { type: "recentred" }, 200, opts(false));
    expect(on.state).toEqual({ mode: "on", highlight: null, idleSince: 200, openingPath: null });
    expect(on.effects).toEqual([]);
  });

  it.each(["calibrating", "recentring", "on", "opening"] as const)("%s + toggle -> off, stops sensors, logs gaze_off(toggle)", (mode) => {
    const state: GazeState = { mode, highlight: "C:\\Users\\u\\Desktop\\a.lnk", idleSince: 0, openingPath: mode === "opening" ? "C:\\a.lnk" : null };
    const { state: next, effects } = step(state, { type: "toggle" }, 500, opts(false));
    expect(next).toEqual({ mode: "off", highlight: null, idleSince: null, openingPath: null });
    expect(effects).toEqual([{ type: "stopSensors" }, { type: "log", event: "gaze_off", fields: { reason: "toggle" } }]);
  });
});

describe("keyword (\"open\")", () => {
  it("on, with a highlight: opens it", () => {
    const { state, effects } = step(onState("C:\\Users\\u\\Desktop\\a.lnk", 0), { type: "keyword" }, 100, opts(true));
    expect(state).toEqual({ mode: "opening", highlight: "C:\\Users\\u\\Desktop\\a.lnk", idleSince: 100, openingPath: "C:\\Users\\u\\Desktop\\a.lnk" });
    expect(effects).toEqual([{ type: "openIcon", path: "C:\\Users\\u\\Desktop\\a.lnk" }]);
  });

  it("on, no highlight: stays on, pill says nothing highlighted, does not open", () => {
    const { state, effects } = step(onState(null, 0), { type: "keyword" }, 100, opts(true));
    expect(state).toEqual({ mode: "on", highlight: null, idleSince: 100, openingPath: null });
    expect(effects).toEqual([{ type: "showPill", kind: "nothingHighlighted" }]);
  });

  it.each(["calibrating", "recentring", "opening"] as const)("ignored while %s", (mode) => {
    const state: GazeState = { mode, highlight: "C:\\a.lnk", idleSince: 0, openingPath: mode === "opening" ? "C:\\a.lnk" : null };
    const { state: next, effects } = step(state, { type: "keyword" }, 100, opts(true));
    expect(next).toEqual(state);
    expect(effects).toEqual([]);
  });
});

describe("open result", () => {
  it("ok: turns off, stops sensors, logs gaze_open(ok, file) then gaze_off(opened)", () => {
    const opening: GazeState = { mode: "opening", highlight: "C:\\Users\\u\\Desktop\\a.lnk", idleSince: 0, openingPath: "C:\\Users\\u\\Desktop\\a.lnk" };
    const { state, effects } = step(opening, { type: "openResult", ok: true }, 300, opts(true));
    expect(state).toEqual({ mode: "off", highlight: null, idleSince: null, openingPath: null });
    expect(effects).toEqual([
      { type: "log", event: "gaze_open", fields: { ok: true, kind: "file" } },
      { type: "stopSensors" },
      { type: "log", event: "gaze_off", fields: { reason: "opened" } },
    ]);
  });

  it("ok, a virtual item (:: path): logs kind virtual", () => {
    const opening: GazeState = { mode: "opening", highlight: "::{645FF040-5081-101B-9F08-00AA002F954E}", idleSince: 0, openingPath: "::{645FF040-5081-101B-9F08-00AA002F954E}" };
    const { effects } = step(opening, { type: "openResult", ok: true }, 300, opts(true));
    expect(effects[0]).toEqual({ type: "log", event: "gaze_open", fields: { ok: true, kind: "virtual" } });
  });

  it("failed: stays on, shows the error in the pill, logs gaze_open(failed), resets the idle clock", () => {
    const opening: GazeState = { mode: "opening", highlight: "C:\\a.lnk", idleSince: 0, openingPath: "C:\\a.lnk" };
    const { state, effects } = step(opening, { type: "openResult", ok: false, error: "Couldn't open that." }, 300, opts(true));
    expect(state).toEqual({ mode: "on", highlight: "C:\\a.lnk", idleSince: 300, openingPath: null });
    expect(effects).toEqual([
      { type: "log", event: "gaze_open", fields: { ok: false, kind: "file", error: "Couldn't open that." } },
      { type: "showPill", kind: "error", message: "Couldn't open that." },
    ]);
  });
});

describe("idle timeout", () => {
  it("tick before idleMs: nothing changes", () => {
    const { state, effects } = step(onState(null, 1000), { type: "tick" }, 1000 + IDLE_MS - 1, opts(true));
    expect(state).toEqual(onState(null, 1000));
    expect(effects).toEqual([]);
  });

  it("tick at or after idleMs: turns off, stops sensors, logs gaze_off(idle)", () => {
    const { state, effects } = step(onState(null, 1000), { type: "tick" }, 1000 + IDLE_MS, opts(true));
    expect(state).toEqual({ mode: "off", highlight: null, idleSince: null, openingPath: null });
    expect(effects).toEqual([{ type: "stopSensors" }, { type: "log", event: "gaze_off", fields: { reason: "idle" } }]);
  });

  it("a keyword resets the clock", () => {
    const afterKeyword = step(onState(null, 1000), { type: "keyword" }, 1000 + IDLE_MS - 1, opts(true)).state;
    expect(afterKeyword.idleSince).toBe(1000 + IDLE_MS - 1);
    const { state, effects } = step(afterKeyword, { type: "tick" }, 1000 + IDLE_MS, opts(true));
    expect(state).toEqual(afterKeyword);
    expect(effects).toEqual([]);
  });

  it("on before the keyword listener is ready (its model still downloading): no idle clock, so no timeout", () => {
    const { state } = step({ mode: "recentring", highlight: null, idleSince: null, openingPath: null }, { type: "recentred" }, 200, opts(true, false));
    expect(state).toEqual({ mode: "on", highlight: null, idleSince: null, openingPath: null });
    const later = step(state, { type: "tick" }, 10 * IDLE_MS, opts(true, false));
    expect(later.state).toEqual(state);
    expect(later.effects).toEqual([]);
  });

  it("the listener becoming ready starts the clock, and a full idleMs from then turns it off", () => {
    const waiting: GazeState = { mode: "on", highlight: null, idleSince: null, openingPath: null };
    const { state, effects } = step(waiting, { type: "listening" }, 5_000, opts(true));
    expect(state).toEqual(onState(null, 5_000));
    expect(effects).toEqual([]);
    expect(step(state, { type: "tick" }, 5_000 + IDLE_MS - 1, opts(true)).state.mode).toBe("on");
    expect(step(state, { type: "tick" }, 5_000 + IDLE_MS, opts(true)).state.mode).toBe("off");
  });

  it("the listener becoming ready restarts a running clock", () => {
    expect(step(onState(null, 1_000), { type: "listening" }, 9_000, opts(true)).state).toEqual(onState(null, 9_000));
  });

  it.each(["off", "calibrating", "recentring"] as const)("the listener becoming ready while %s changes nothing (the clock starts on entering on)", (mode) => {
    const state: GazeState = { mode, highlight: null, idleSince: null, openingPath: null };
    const { state: next, effects } = step(state, { type: "listening" }, 100, opts(true));
    expect(next).toEqual(state);
    expect(effects).toEqual([]);
  });

  it.each(["calibrating", "recentring"] as const)("does not fire during %s, no matter how much time passed", (mode) => {
    const state: GazeState = { mode, highlight: null, idleSince: null, openingPath: null };
    const { state: next, effects } = step(state, { type: "tick" }, 10 * IDLE_MS, opts(true));
    expect(next).toEqual(state);
    expect(effects).toEqual([]);
  });
});

describe("locked", () => {
  it.each(["calibrating", "recentring", "on", "opening"] as const)("%s + locked -> off, stops sensors, logs gaze_off(locked)", (mode) => {
    const state: GazeState = { mode, highlight: null, idleSince: 0, openingPath: mode === "opening" ? "C:\\a.lnk" : null };
    const { state: next, effects } = step(state, { type: "locked" }, 500, opts(true));
    expect(next).toEqual(initialGazeState());
    expect(effects).toEqual([{ type: "stopSensors" }, { type: "log", event: "gaze_off", fields: { reason: "locked" } }]);
  });

  it("off + locked: nothing", () => {
    expect(step(initialGazeState(), { type: "locked" }, 0, opts(true))).toEqual({ state: initialGazeState(), effects: [] });
  });
});

describe("recalibrate", () => {
  it("from off: turns on (starts sensors, logs gaze_on) and goes to calibrating", () => {
    const { state, effects } = step(initialGazeState(), { type: "recalibrate" }, 0, opts(true));
    expect(state).toEqual({ mode: "calibrating", highlight: null, idleSince: null, openingPath: null });
    expect(effects).toEqual([{ type: "startSensors" }, { type: "log", event: "gaze_on", fields: {} }]);
  });

  it("from on: goes to calibrating without starting sensors again", () => {
    const { state, effects } = step(onState("C:\\a.lnk", 0), { type: "recalibrate" }, 500, opts(true));
    expect(state).toEqual({ mode: "calibrating", highlight: null, idleSince: null, openingPath: null });
    expect(effects).toEqual([]);
  });
});

describe("calibration failed", () => {
  it("turns off, stops sensors, logs gaze_off(error), shows the error in the pill", () => {
    const calibrating: GazeState = { mode: "calibrating", highlight: null, idleSince: null, openingPath: null };
    const { state, effects } = step(calibrating, { type: "calibrated", ok: false, error: "No face detected." }, 100, opts(false));
    expect(state).toEqual({ mode: "off", highlight: null, idleSince: null, openingPath: null });
    expect(effects).toEqual([
      { type: "stopSensors" },
      { type: "log", event: "gaze_off", fields: { reason: "error" } },
      { type: "showPill", kind: "error", message: "No face detected." },
    ]);
  });
});

describe("fatal error", () => {
  it.each(["calibrating", "recentring", "on", "opening"] as const)("from %s: turns off the same way as a calibration failure", (mode) => {
    const state: GazeState = { mode, highlight: null, idleSince: 0, openingPath: mode === "opening" ? "C:\\a.lnk" : null };
    const { state: next, effects } = step(state, { type: "fatalError", error: "Camera failed." }, 100, opts(true));
    expect(next).toEqual({ mode: "off", highlight: null, idleSince: null, openingPath: null });
    expect(effects).toEqual([
      { type: "stopSensors" },
      { type: "log", event: "gaze_off", fields: { reason: "error" } },
      { type: "showPill", kind: "error", message: "Camera failed." },
    ]);
  });

  it("from off: ignored (sensors are not running)", () => {
    const { state, effects } = step(initialGazeState(), { type: "fatalError", error: "Camera failed." }, 100, opts(true));
    expect(state).toEqual(initialGazeState());
    expect(effects).toEqual([]);
  });
});

describe("highlight", () => {
  it("updates the current highlight without any effects, while on", () => {
    const { state, effects } = step(onState(null, 0), { type: "highlight", path: "C:\\a.lnk" }, 50, opts(true));
    expect(state).toEqual(onState("C:\\a.lnk", 0));
    expect(effects).toEqual([]);
  });

  it("updates the current highlight while opening too", () => {
    const opening: GazeState = { mode: "opening", highlight: "C:\\a.lnk", idleSince: 0, openingPath: "C:\\a.lnk" };
    const { state, effects } = step(opening, { type: "highlight", path: "C:\\b.lnk" }, 50, opts(true));
    expect(state).toEqual({ ...opening, highlight: "C:\\b.lnk" });
    expect(effects).toEqual([]);
  });

  it.each(["off", "calibrating", "recentring"] as const)("ignored while %s (no state change, no effects)", (mode) => {
    const state: GazeState = { mode, highlight: null, idleSince: null, openingPath: null };
    const { state: next, effects } = step(state, { type: "highlight", path: "C:\\a.lnk" }, 50, opts(true));
    expect(next).toEqual(state);
    expect(effects).toEqual([]);
  });
});

describe("entering on starts with no highlight", () => {
  it("a highlight reported during calibrating is ignored, so recentred -> on starts clean, and an immediate keyword finds nothing highlighted", () => {
    const calibrating = step(initialGazeState(), { type: "toggle" }, 0, opts(false)).state;
    const stillCalibrating = step(calibrating, { type: "highlight", path: "C:\\stray.lnk" }, 10, opts(false));
    // Sanity: the stray highlight event during calibrating changed nothing.
    expect(stillCalibrating.state).toEqual(calibrating);

    const recentring = step(stillCalibrating.state, { type: "calibrated", ok: true }, 100, opts(false)).state;
    const on = step(recentring, { type: "recentred" }, 200, opts(false)).state;
    expect(on).toEqual({ mode: "on", highlight: null, idleSince: 200, openingPath: null });

    // Before the live pointer has reported anything since "on" began, "open" must find nothing highlighted.
    const { effects } = step(on, { type: "keyword" }, 210, opts(false));
    expect(effects).toEqual([{ type: "showPill", kind: "nothingHighlighted" }]);
  });

  it("recentred always resets highlight to null, even if recentring somehow carried a stale one", () => {
    // Defends the reset itself, independent of the onHighlight gate above.
    const recentringWithStaleHighlight: GazeState = { mode: "recentring", highlight: "C:\\stale.lnk", idleSince: null, openingPath: null };
    const { state } = step(recentringWithStaleHighlight, { type: "recentred" }, 300, opts(false));
    expect(state).toEqual({ mode: "on", highlight: null, idleSince: 300, openingPath: null });
  });
});
