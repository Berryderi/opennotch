import { describe, expect, it } from "vitest";
import { AIM2_PAUSE_MS, AIM2_TARGETS, AIM2_TIMEOUT_MS, type AimMainToPage, type AimPageToMain, type AimShowPayload } from "../src/core/gaze/aim2";
import { layoutFrom, type LayoutDisplay, type Rectangle } from "../src/core/screen/displays";
import type { Logger } from "../src/core/log";
import { CursorAim, type Aim2Record, type AimWindowPort, type CursorAimDeps } from "../src/gaze/cursorAim";

const identity = (r: Rectangle): Rectangle => r;
const LAYOUT = layoutFrom(
  [
    { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
    { id: 1, bounds: { x: -1920, y: 3, width: 1920, height: 1080 }, scaleFactor: 1 },
  ],
  2,
  identity,
);

class FakeWindow implements AimWindowPort {
  sent: AimShowPayload[] = [];
  closed = false;
  private listeners = new Map<string, (raw: unknown) => void>();
  constructor(
    readonly display: LayoutDisplay,
    readonly onFailed: (error: string) => void,
  ) {}
  send<K extends keyof AimMainToPage>(_channel: K, payload: AimMainToPage[K]): void {
    this.sent.push(payload);
  }
  on(channel: keyof AimPageToMain, listener: (raw: unknown) => void): void {
    this.listeners.set(channel, listener);
  }
  close(): void {
    this.closed = true;
  }
  emit(channel: keyof AimPageToMain, raw: unknown): void {
    this.listeners.get(channel)?.(raw);
  }
  get last(): AimShowPayload | undefined {
    return this.sent.at(-1);
  }
}

function setup(save: (fileName: string, record: Aim2Record) => void = () => {}) {
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const push = (event: string, data: Record<string, unknown> = {}) => void events.push({ event, data });
  const log: Logger = { info: push, warn: push, error: push };
  const clock = { t: 0 };
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const windows: FakeWindow[] = [];
  const calls: string[] = [];
  const saved: Aim2Record[] = [];
  const deps: CursorAimDeps = {
    log,
    now: () => clock.t,
    after: (ms, fn) => {
      const timer = { at: clock.t + ms, fn, live: true };
      timers.push(timer);
      return () => void (timer.live = false);
    },
    profileDir: "C:\\Users\\casey",
    createAimWindow: (display, onFailed) => {
      const w = new FakeWindow(display, onFailed);
      windows.push(w);
      return w;
    },
    saveResult: (fileName, record) => {
      save(fileName, record);
      saved.push(record);
    },
    click: () => void calls.push("click"),
    end: () => void calls.push("end"),
    recalibrate: () => void calls.push("recalibrate"),
    failed: (error) => void calls.push(`failed: ${error}`),
  };
  const advance = (ms: number): void => {
    const end = clock.t + ms;
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock.t = due.at;
      due.live = false;
      due.fn();
    }
    clock.t = end;
  };
  const aim = new CursorAim(deps, LAYOUT);
  aim.start();
  for (const w of windows) w.emit("aim:ready", {});
  const primary = windows.find((w) => w.display.primary)!;
  /** The window currently showing the target, and the target's id. */
  const target = (): { window: FakeWindow; id: number } => {
    const window = windows.find((w) => w.last?.target !== null && w.last?.target !== undefined)!;
    return { window, id: window.last!.target! };
  };
  /** Space, the helper's click, and the trusted click landing on `id` in `window`. */
  const clickOn = (window: FakeWindow, id: number, afterMs = 600): void => {
    window.emit("aim:key", { key: "space" });
    advance(afterMs);
    aim.acted();
    window.emit("aim:clicked", { id });
  };
  return { aim, windows, primary, calls, saved, events, clock, advance, target, clickOn };
}

describe("CursorAim", () => {
  it("opens a window per display with its own buttons, and waits for a Space before timing anything", () => {
    const t = setup();
    expect(t.windows).toHaveLength(2);
    expect(t.primary.last?.hint).toBe("Aim test: click this window, then press Space to start");
    expect(t.windows.every((w) => w.last!.buttons.every((b) => b.display === w.display.id))).toBe(true);
    expect(t.windows.every((w) => w.last!.target === null)).toBe(true);
    t.advance(60_000);
    expect(t.saved).toEqual([]);
  });

  it("runs nine targets: Space asks for the click, the real click scores it, and the numbers are saved", () => {
    const names: string[] = [];
    const t = setup((fileName) => void names.push(fileName));
    t.primary.emit("aim:key", { key: "space" });
    for (let i = 0; i < AIM2_TARGETS; i++) {
      const { window, id } = t.target();
      t.clickOn(window, id);
      t.advance(AIM2_PAUSE_MS);
    }
    expect(t.calls).toEqual(Array(AIM2_TARGETS).fill("click"));
    expect(t.saved).toHaveLength(1);
    expect(t.saved[0]).toMatchObject({ type: "aim2", run: 1, snap: true, strayClicks: 0, summary: { hits: "9/9", medianHitMs: 600, wrong: 0, timedOut: 0 } });
    expect(names[0]).toMatch(/^gaze-aim2-.*\.json$/);
    expect(t.primary.last?.hint).toMatch(/^Aim test: hits 9\/9 .*run 1 saved in the logs folder.*R run again · C recalibrate · Esc end$/);
  });

  it("scores a wrong button and a time-out", () => {
    const t = setup();
    t.primary.emit("aim:key", { key: "space" });
    const first = t.target();
    const wrong = first.window.last!.buttons.find((b) => b.id !== first.id)!.id;
    t.clickOn(first.window, wrong);
    t.advance(AIM2_PAUSE_MS);
    t.advance(AIM2_TIMEOUT_MS);
    t.advance(AIM2_PAUSE_MS);
    for (let i = 2; i < AIM2_TARGETS; i++) {
      const { window, id } = t.target();
      t.clickOn(window, id);
      t.advance(AIM2_PAUSE_MS);
    }
    expect(t.saved[0]!.summary).toMatchObject({ hits: "7/9", wrong: 1, timedOut: 1 });
  });

  it("ignores a click the helper didn't send (a hand on the mouse), counting it as stray", () => {
    const t = setup();
    t.primary.emit("aim:key", { key: "space" });
    const { window, id } = t.target();
    window.emit("aim:clicked", { id });
    expect(t.target().id).toBe(id);
    t.clickOn(window, id);
    t.advance(AIM2_PAUSE_MS);
    expect(t.target().id).not.toBe(id);
    for (let i = 1; i < AIM2_TARGETS; i++) {
      const next = t.target();
      t.clickOn(next.window, next.id);
      t.advance(AIM2_PAUSE_MS);
    }
    expect(t.saved[0]!.strayClicks).toBe(1);
  });

  it("counts a cancelled cue on the target it happened on", () => {
    const t = setup();
    t.primary.emit("aim:key", { key: "space" });
    t.aim.cancelled();
    const { window, id } = t.target();
    t.clickOn(window, id);
    t.advance(AIM2_PAUSE_MS);
    for (let i = 1; i < AIM2_TARGETS; i++) {
      const next = t.target();
      t.clickOn(next.window, next.id);
      t.advance(AIM2_PAUSE_MS);
    }
    expect(t.saved[0]!.results[0]!.cancels).toBe(1);
  });

  it("says when a run could not be saved, and keeps its summary in the log", () => {
    const t = setup(() => {
      throw new Error("disk full");
    });
    t.primary.emit("aim:key", { key: "space" });
    for (let i = 0; i < AIM2_TARGETS; i++) {
      const { window, id } = t.target();
      t.clickOn(window, id);
      t.advance(AIM2_PAUSE_MS);
    }
    expect(t.primary.last?.hint).toMatch(/run 1 NOT saved \(see the log\)/);
    expect(t.events.some((e) => e.event === "gaze_aim_result")).toBe(true);
    expect(t.events.some((e) => e.event === "gaze_aim_save_failed")).toBe(true);
  });

  it("R runs again, C recalibrates, Esc ends", () => {
    const t = setup();
    t.primary.emit("aim:key", { key: "escape" });
    t.primary.emit("aim:key", { key: "space" });
    for (let i = 0; i < AIM2_TARGETS; i++) {
      const { window, id } = t.target();
      t.clickOn(window, id);
      t.advance(AIM2_PAUSE_MS);
    }
    t.primary.emit("aim:key", { key: "c" });
    t.primary.emit("aim:key", { key: "r" });
    expect(t.target()).toBeDefined();
    expect(t.calls.filter((c) => c !== "click")).toEqual(["end", "recalibrate"]);
  });

  it("ignores a click on a button that window doesn't show", () => {
    const t = setup();
    t.primary.emit("aim:key", { key: "space" });
    const { window, id } = t.target();
    window.emit("aim:key", { key: "space" });
    t.aim.acted();
    window.emit("aim:clicked", { id: 99_999 });
    expect(t.target().id).toBe(id);
    expect(t.events).toContainEqual({ event: "gaze_message_invalid", data: { channel: "aim:clicked" } });
  });

  it("closes its windows, and reports a window closed by anything else", () => {
    const t = setup();
    t.windows[1]!.onFailed("closed");
    expect(t.calls).toEqual(["failed: The aim test window closed."]);
    t.aim.close();
    expect(t.windows.every((w) => w.closed)).toBe(true);
  });
});
