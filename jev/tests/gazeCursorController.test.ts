import { describe, expect, it } from "vitest";
import type { AimMainToPage, AimPageToMain } from "../src/core/gaze/aim2";
import { CURSOR_CALIBRATION_VERSION, type CursorCalibration } from "../src/core/gaze/cursorCalibration";
import type { HelperProcess } from "../src/core/gaze/cursorHelper";
import type { CursorMainToPage, CursorPageToMain, DrawPayload, OverlayRole } from "../src/core/gaze/cursorProtocol";
import { CUE_ESCAPE_PX, FIT_TERMS, PRE_SPEECH_MS, SCROLL_NOTCHES } from "../src/core/gaze/cursorTuning";
import { layoutFrom, type Layout, type LayoutDisplay, type Rectangle } from "../src/core/screen/displays";
import { FEATURE_COUNT } from "../src/core/gaze/features";
import type { KwsReply, KwsRequest, KwsWorkerHandle } from "../src/core/gaze/keyword";
import { KWS_MODEL } from "../src/core/gaze/models";
import type { Point } from "../src/core/screen/point";
import type { Logger } from "../src/core/log";
import type { Aim2Record, AimWindowPort } from "../src/gaze/cursorAim";
import { CursorController, type CursorControllerDeps, type CursorOverlayPort } from "../src/gaze/cursorController";

const identity = (r: Rectangle): Rectangle => r;
/** This PC: the secondary sits left of the primary, 3 px lower, both 1920×1080 at 100 %. */
const LAYOUT: Layout = layoutFrom(
  [
    { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
    { id: 1, bounds: { x: -1920, y: 3, width: 1920, height: 1080 }, scaleFactor: 1 },
  ],
  2,
  identity,
);
const K = FEATURE_COUNT[FIT_TERMS];
const FIT = { mean: Array<number>(K).fill(0), std: Array<number>(K).fill(1), wx: [1, ...Array<number>(K).fill(0)], wy: [0, 1, ...Array<number>(K - 1).fill(0)] };
const SAVED: CursorCalibration = { version: CURSOR_CALIBRATION_VERSION, terms: FIT_TERMS, fit: FIT, displays: LAYOUT.map((d) => ({ ...d.phys })) };
const IDLE_MS = 120_000;
const PROFILE = "C:\\Users\\casey";
/** A 24 px button on the secondary display. */
const BUTTON = { t: "Button", x: -1000, y: 100, w: 24, h: 24 };
const ON_PILL = "Gaze on · say click it · Ctrl+Alt+G to stop";

class FakeAimWindow implements AimWindowPort {
  sent: [keyof AimMainToPage, unknown][] = [];
  closed = false;
  private listeners = new Map<string, (raw: unknown) => void>();
  constructor(
    readonly display: LayoutDisplay,
    readonly onFailed: (error: string) => void,
  ) {}
  send<K extends keyof AimMainToPage>(channel: K, payload: AimMainToPage[K]): void {
    this.sent.push([channel, payload]);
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
}

class FakeOverlay implements CursorOverlayPort {
  sent: [keyof CursorMainToPage, unknown][] = [];
  closed = false;
  private listeners = new Map<string, (raw: unknown) => void>();
  constructor(
    readonly display: LayoutDisplay,
    readonly role: OverlayRole,
    readonly onFailed: (error: string) => void,
  ) {}
  send<K extends keyof CursorMainToPage>(channel: K, payload: CursorMainToPage[K]): void {
    this.sent.push([channel, payload]);
  }
  on(channel: keyof CursorPageToMain, listener: (raw: unknown) => void): void {
    this.listeners.set(channel, listener);
  }
  close(): void {
    this.closed = true;
  }
  emit(channel: keyof CursorPageToMain, raw: unknown): void {
    this.listeners.get(channel)?.(raw);
  }
  last<K extends keyof CursorMainToPage>(channel: K): CursorMainToPage[K] | undefined {
    return this.sent.filter(([c]) => c === channel).at(-1)?.[1] as CursorMainToPage[K] | undefined;
  }
  get drawn(): DrawPayload | undefined {
    return this.last("cursor:draw");
  }
}

class FakeWorker implements KwsWorkerHandle {
  posted: KwsRequest[] = [];
  killed = false;
  private onMsg: (m: KwsReply) => void = () => {};
  private onEnd: (code: number) => void = () => {};
  postMessage(message: KwsRequest): void {
    this.posted.push(message);
  }
  onMessage(callback: (message: KwsReply) => void): void {
    this.onMsg = callback;
  }
  onExit(callback: (code: number) => void): void {
    this.onEnd = callback;
  }
  kill(): void {
    this.killed = true;
  }
  reply(message: KwsReply): void {
    this.onMsg(message);
  }
  exit(code: number): void {
    this.onEnd(code);
  }
}

/** A pointer helper that behaves like the real one: it keeps a pointer position and answers every line. */
class FakeHelper implements HelperProcess {
  written: string[] = [];
  killed = false;
  pointer: Point = { x: 0, y: 0 };
  items: Array<typeof BUTTON> = [];
  actReply: "ok" | "elevated" | "blocked" = "ok";
  acts: string[] = [];
  /** Lookups wait until `releaseNear()`: a slow UI Automation call. */
  holdNear = false;
  private heldNear: string[] = [];
  private lineCallback: (line: string) => void = () => {};
  private exitCallbacks: ((code: number | null) => void)[] = [];
  write(line: string): void {
    this.written.push(line);
    const reply = this.answer(line.split(" "));
    if (this.holdNear && line.includes(" near ")) this.heldNear.push(reply);
    else this.lineCallback(reply);
  }
  onLine(callback: (line: string) => void): void {
    this.lineCallback = callback;
  }
  onExit(callback: (code: number | null) => void): void {
    this.exitCallbacks.push(callback);
  }
  kill(): void {
    this.killed = true;
  }
  ready(): void {
    this.lineCallback('{"ready":true}');
  }
  exit(code: number | null): void {
    for (const callback of this.exitCallbacks) callback(code);
  }
  releaseNear(): void {
    const held = this.heldNear;
    this.heldNear = [];
    for (const reply of held) this.lineCallback(reply);
  }
  private answer([id, cmd, ...args]: string[]): string {
    const at = (): string => `"x":${this.pointer.x},"y":${this.pointer.y}`;
    switch (cmd) {
      case "near":
        return JSON.stringify({ id: Number(id), ok: true, items: this.items, ms: 5 });
      case "pos":
        return `{"id":${id},"ok":true,"moved":false,${at()}}`;
      case "move": {
        if (args[2] !== "-" && (Number(args[2]) !== this.pointer.x || Number(args[3]) !== this.pointer.y)) return `{"id":${id},"ok":true,"moved":false,${at()}}`;
        this.pointer = { x: Number(args[0]), y: Number(args[1]) };
        return `{"id":${id},"ok":true,"moved":true,${at()}}`;
      }
      case "act":
        this.acts.push(args.join(" "));
        return this.actReply === "ok" ? `{"id":${id},"ok":true}` : `{"id":${id},"ok":false,"reason":"${this.actReply}"}`;
      default:
        return `{"id":${id},"ok":false,"reason":"bad"}`;
    }
  }
}

interface Setup {
  calibration?: CursorCalibration | null;
  barVisible?: () => boolean;
  aimTest?: boolean;
  commands?: "keywords" | "external";
}

function setup(opts: Setup = {}) {
  const events: { level: string; event: string; data: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data = {}) => void events.push({ level: "info", event, data }),
    warn: (event, data = {}) => void events.push({ level: "warn", event, data }),
    error: (event, data = {}) => void events.push({ level: "error", event, data }),
  };
  const clock = { t: 1_000 };
  const ticks = new Set<() => void>();
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const overlays: FakeOverlay[] = [];
  const workers: FakeWorker[] = [];
  const helpers: FakeHelper[] = [];
  const aimWindows: FakeAimWindow[] = [];
  const aimSaves: Aim2Record[] = [];
  const saved: CursorCalibration[] = [];
  const changes: boolean[] = [];
  const notices: string[] = [];
  const downloads: string[] = [];
  let layout: () => Layout = () => LAYOUT;
  const deps: CursorControllerDeps = {
    log,
    profileDir: PROFILE,
    now: () => clock.t,
    // the keyword model is absent in the external-commands tests: it must neither be required nor downloaded
    modelReady: (model) => model.id !== KWS_MODEL.id || opts.commands !== "external",
    downloadModel: async (model) => void downloads.push(model.id),
    removeCorruptFiles: async () => [],
    hotkey: "Control+Alt+G",
    idleMs: IDLE_MS,
    every: (_ms, fn) => {
      ticks.add(fn);
      return () => void ticks.delete(fn);
    },
    after: (ms, fn) => {
      const timer = { at: clock.t + ms, fn, live: true };
      timers.push(timer);
      return () => void (timer.live = false);
    },
    layout: () => layout(),
    createOverlay: (display, role, onFailed) => {
      const overlay = new FakeOverlay(display, role, onFailed);
      overlays.push(overlay);
      return overlay;
    },
    spawnKeywordWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    spawnHelper: () => {
      const helper = new FakeHelper();
      helpers.push(helper);
      return helper;
    },
    loadCalibration: () => (opts.calibration === undefined ? SAVED : opts.calibration),
    saveCalibration: (cal) => void saved.push(cal),
    onChange: (on) => void changes.push(on),
    notify: (text) => void notices.push(text),
    barVisible: opts.barVisible ?? (() => false),
    aimTest: opts.aimTest ?? false,
    commands: opts.commands,
    createAimWindow: (display, onFailed) => {
      const window = new FakeAimWindow(display, onFailed);
      aimWindows.push(window);
      return window;
    },
    saveAimResult: (_fileName, record) => void aimSaves.push(record),
  };
  const controller = new CursorController(deps);
  /** Moves the clock on by `ms`, firing each `after` timer that comes due, in order. */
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
  const tick = (): void => {
    for (const fn of [...ticks]) fn();
  };
  const setLayout = (next: () => Layout): void => {
    layout = next;
  };
  return { controller, events, clock, overlays, workers, helpers, aimWindows, aimSaves, saved, changes, notices, downloads, advance, tick, setLayout };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

/** Gaze on with a saved fit: helper ready, both pages ready, re-centred, keyword model in. */
async function live(opts: Setup = {}) {
  const t = setup(opts);
  t.controller.toggle();
  await flush();
  t.helpers[0]!.ready();
  for (const overlay of t.overlays) overlay.emit("cursor:ready", {});
  const tracker = t.overlays.find((o) => o.role === "tracker")!;
  tracker.emit("cursor:recentred", { offset: { x: 0, y: 0 } });
  await flush();
  return { ...t, tracker, secondary: t.overlays.find((o) => o.role === "draw")!, helper: t.helpers[0]!, worker: t.workers[0]! };
}

type Live = Awaited<ReturnType<typeof live>>;

/** One camera frame (~33 ms later) with the head pointing at `at` (null: no face). */
async function look(t: Live, at: Point | null): Promise<void> {
  t.clock.t += 33;
  t.tracker.emit("cursor:point", { at });
  await flush();
}

/** Says a phrase and lets its cue run out. */
async function say(t: Live, keyword: "click_it" | "double_click" | "open_it" | "right_click" | "scroll_down" | "scroll_up"): Promise<void> {
  t.worker.reply({ type: "keyword", keyword });
  await flush();
}

describe("CursorController", () => {
  it("turns on with the helper, the keyword worker and one overlay per display, the tracker on the primary first", async () => {
    const t = await live();
    expect(t.overlays.map((o) => [o.display.id, o.role])).toEqual([
      [2, "tracker"],
      [1, "draw"],
    ]);
    expect(t.workers).toHaveLength(1);
    expect(t.changes).toEqual([true]);
    expect(t.events).toContainEqual({ level: "info", event: "gaze_on", data: { mode: "cursor" } });
    expect(t.tracker.last("cursor:init")).toEqual({ calibration: FIT, mic: true });
    expect(t.tracker.last("cursor:recentre")).toEqual({ centre: { x: 960, y: 540 } });
    expect(t.tracker.drawn?.pill).toBe(ON_PILL);
    expect(t.secondary.drawn?.pill).toBeNull();
    expect(t.controller.on).toBe(true);
  });

  it("calibrates across both displays when there is no saved fit, and saves the fit with the layout", async () => {
    const t = setup({ calibration: null });
    t.controller.toggle();
    await flush();
    for (const overlay of t.overlays) overlay.emit("cursor:ready", {});
    const tracker = t.overlays[0]!;
    expect(tracker.last("cursor:calibrate")?.dots).toHaveLength(10);
    tracker.emit("cursor:calibrated", { fit: FIT });
    expect(t.saved).toEqual([SAVED]);
    expect(tracker.last("cursor:recentre")).toEqual({ centre: { x: 960, y: 540 } });
  });

  it("calibrates again when the saved fit was made on other displays", async () => {
    const t = setup({ calibration: { ...SAVED, displays: [SAVED.displays[1]!] } });
    t.controller.toggle();
    await flush();
    for (const overlay of t.overlays) overlay.emit("cursor:ready", {});
    expect(t.overlays[0]!.last("cursor:calibrate")).toBeDefined();
    expect(t.overlays[0]!.last("cursor:init")).toEqual({ calibration: null, mic: true });
  });

  it("draws the calibration dot on the display it is on, in that window's px", async () => {
    const t = setup({ calibration: null });
    t.controller.toggle();
    await flush();
    for (const overlay of t.overlays) overlay.emit("cursor:ready", {});
    const [tracker, secondary] = t.overlays as [FakeOverlay, FakeOverlay];
    tracker.emit("cursor:dot", { at: { x: -960, y: 543 } });
    expect(secondary.drawn?.dot).toEqual({ x: 960, y: 540 });
    expect(tracker.drawn?.dot).toBeNull();
    expect(secondary.drawn?.pill).toMatch(/Point your nose at each dot.*10 dots/);
  });

  it("moves the real pointer where the head points, then snaps it to a clickable nearby", async () => {
    const t = await live();
    t.helper.items = [BUTTON];
    await look(t, { x: -990, y: 90 });
    // The first frame's lookup hasn't answered yet: the pointer goes to the point itself.
    expect(t.helper.pointer).toEqual({ x: -990, y: 90 });
    expect(t.helper.written.some((l) => l.endsWith(" near -990 90 76"))).toBe(true);
    await look(t, { x: -991, y: 91 });
    expect(t.helper.pointer).toEqual({ x: -988, y: 112 });
    expect(t.secondary.drawn?.ring).toEqual({ x: 920, y: 97, w: 24, h: 24 });
    expect(t.tracker.drawn?.ring).toBeNull();
  });

  it("lets the hand have the pointer, and takes it back once the mouse has been still for 1.5 s", async () => {
    const t = await live();
    await look(t, { x: 100, y: 100 });
    expect(t.helper.pointer).toEqual({ x: 100, y: 100 });
    t.helper.pointer = { x: 700, y: 300 };
    await look(t, { x: 110, y: 100 });
    expect(t.helper.pointer).toEqual({ x: 700, y: 300 });
    expect(t.events).toContainEqual({ level: "info", event: "gaze_hand", data: { holding: true } });
    t.clock.t += 1000;
    await look(t, { x: 120, y: 100 });
    expect(t.helper.pointer).toEqual({ x: 700, y: 300 });
    t.clock.t += 500;
    await look(t, { x: 130, y: 100 });
    expect(t.helper.pointer).toEqual({ x: 130, y: 100 });
    expect(t.events).toContainEqual({ level: "info", event: "gaze_hand", data: { holding: false } });
  });

  it("'click it' shows the cue on the target, then clicks there and stays on", async () => {
    const t = await live();
    t.helper.items = [BUTTON];
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -991, y: 91 });
    await say(t, "click_it");
    expect(t.secondary.drawn?.cue).toEqual({ rect: { x: 920, y: 97, w: 24, h: 24 }, ms: 500, id: 1 });
    expect(t.helper.acts).toEqual([]);
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual(["click"]);
    expect(t.secondary.drawn?.cue).toBeNull();
    expect(t.events).toContainEqual({ level: "info", event: "gaze_action", data: { command: "click", ok: true } });
    expect(t.controller.on).toBe(true);
  });

  it("cancels the click when the head moves the pointer off the target", async () => {
    const t = await live();
    t.helper.items = [BUTTON];
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -991, y: 91 });
    await say(t, "click_it");
    await look(t, { x: -700, y: 500 });
    expect(t.secondary.drawn?.pill).toBe("Cancelled");
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual([]);
  });

  it("cancels the click when the hand moves the mouse during the cue", async () => {
    const t = await live();
    t.helper.items = [BUTTON];
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -991, y: 91 });
    await say(t, "click_it");
    t.helper.pointer = { x: 300, y: 300 };
    await look(t, { x: -991, y: 92 });
    expect(t.tracker.drawn?.pill).toBe("Cancelled");
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual([]);
  });

  it("forgets what it snapped to once an action has changed the screen, even with a still head", async () => {
    const t = await live();
    t.helper.items = [BUTTON];
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -991, y: 91 });
    expect(t.secondary.drawn?.ring).not.toBeNull();
    t.helper.items = []; // the page scrolled: the button is gone
    await say(t, "scroll_down");
    t.advance(200);
    await look(t, { x: -991, y: 91 }); // the head has not moved
    await look(t, { x: -991, y: 91 });
    expect(t.secondary.drawn?.ring).toBeNull();
    expect(t.helper.pointer).toEqual({ x: -991, y: 91 });
  });

  it("looks the screen up again after a while even if the head is still", async () => {
    const t = await live();
    t.helper.items = [];
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -990, y: 90 });
    expect(t.secondary.drawn?.ring).toBeNull();
    t.helper.items = [BUTTON]; // a dialog opened under the gaze
    t.clock.t += 1000;
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -990, y: 90 });
    expect(t.secondary.drawn?.ring).toEqual({ x: 920, y: 97, w: 24, h: 24 });
  });

  it("sends the pointer to the nearest display point when a snapped button is half off the screen", async () => {
    const t = await live();
    t.helper.items = [{ t: "Button", x: 1910, y: 300, w: 40, h: 24 }]; // centre x = 1930, right of the primary
    await look(t, { x: 1915, y: 310 });
    await look(t, { x: 1915, y: 311 });
    expect(t.helper.pointer.x).toBeLessThan(1920);
  });

  it("does not click where the hand left the mouse when the face is lost during the cue", async () => {
    const t = await live();
    t.helper.items = [BUTTON];
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -991, y: 91 });
    await say(t, "click_it");
    t.helper.pointer = { x: 300, y: 300 }; // the user looked away and grabbed the mouse: no face frames arrive
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual([]);
    expect(t.events).toContainEqual({ level: "info", event: "gaze_action", data: { command: "click", ok: false, reason: "cancelled" } });
  });

  it("still clicks after the pointer check when the hand did not move", async () => {
    const t = await live();
    t.helper.items = [BUTTON];
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -991, y: 91 });
    await say(t, "click_it");
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual(["click"]);
  });

  it("scrolls at once, by the configured notches", async () => {
    const t = await live();
    await look(t, { x: 100, y: 100 });
    await say(t, "scroll_down");
    await say(t, "scroll_up");
    expect(t.helper.acts).toEqual([`scroll -${SCROLL_NOTCHES}`, `scroll ${SCROLL_NOTCHES}`]);
  });

  it("hears 'open it' and 'double click' as a double click, 'right click' as a right click", async () => {
    const t = await live();
    await look(t, { x: 100, y: 100 });
    for (const phrase of ["open_it", "double_click", "right_click"] as const) {
      await say(t, phrase);
      t.advance(500);
      await flush();
    }
    expect(t.helper.acts).toEqual(["double", "double", "right"]);
  });

  it("says so when an admin window is under the pointer, and stays on", async () => {
    const t = await live();
    await look(t, { x: 100, y: 100 });
    t.helper.actReply = "elevated";
    await say(t, "click_it");
    t.advance(500);
    await flush();
    expect(t.tracker.drawn?.pill).toBe("Can't click in an admin window");
    expect(t.controller.on).toBe(true);
  });

  it("ignores commands while the launcher bar is showing", async () => {
    const t = await live({ barVisible: () => true });
    await look(t, { x: 100, y: 100 });
    await say(t, "click_it");
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual([]);
    expect(t.events).toContainEqual({ level: "info", event: "gaze_keyword_ignored", data: { reason: "bar" } });
  });

  it("does not click when the launcher bar opens while the click cue shows", async () => {
    let bar = false;
    const t = await live({ barVisible: () => bar });
    await look(t, { x: 100, y: 100 });
    await say(t, "click_it");
    bar = true;
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual([]);
    expect(t.tracker.drawn?.pill).toBe("Cancelled");
    expect(t.events).toContainEqual({ level: "info", event: "gaze_action", data: { command: "click", ok: false, reason: "cancelled" } });
    expect(t.controller.on).toBe(true);
  });

  it("with no face, says so, leaves the pointer where it is, and still acts there", async () => {
    const t = await live();
    await look(t, { x: 100, y: 100 });
    await look(t, null);
    expect(t.tracker.drawn?.pill).toBe("No face — look at the screen");
    expect(t.helper.pointer).toEqual({ x: 100, y: 100 });
    await say(t, "click_it");
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual(["click"]);
  });

  it("turns off after gazeIdleMs without a command, and every command restarts the clock", async () => {
    const t = await live();
    await look(t, { x: 100, y: 100 });
    t.clock.t += IDLE_MS - 1000;
    t.tick();
    await say(t, "scroll_down");
    t.clock.t += IDLE_MS - 1000;
    t.tick();
    expect(t.controller.on).toBe(true);
    t.clock.t += 1000;
    t.tick();
    expect(t.controller.on).toBe(false);
    expect(t.events).toContainEqual({ level: "info", event: "gaze_off", data: { reason: "idle" } });
    expect(t.overlays.every((o) => o.closed)).toBe(true);
    expect(t.helper.killed).toBe(true);
    expect(t.worker.killed).toBe(true);
  });

  it("turns off quietly when the session locks", async () => {
    const t = await live();
    t.controller.locked();
    expect(t.controller.on).toBe(false);
    expect(t.changes).toEqual([true, false]);
    expect(t.events).toContainEqual({ level: "info", event: "gaze_off", data: { reason: "locked" } });
    expect(t.notices).toEqual([]);
  });

  it("turns off with a tray notice when the screens change, and ignores a change that leaves them the same", async () => {
    const t = await live();
    t.controller.displaysChanged();
    expect(t.controller.on).toBe(true);
    t.setLayout(() => LAYOUT.filter((d) => d.primary));
    t.controller.displaysChanged();
    expect(t.controller.on).toBe(false);
    expect(t.notices).toEqual(["The screens changed, so gaze turned off."]);
  });

  it("turns off with a tray notice when the pointer helper dies", async () => {
    const t = await live();
    t.helper.exit(1);
    await flush();
    expect(t.controller.on).toBe(false);
    expect(t.notices).toEqual(["The pointer helper stopped."]);
  });

  it("turns off with a tray notice when the pointer helper can't start", async () => {
    const t = setup();
    t.controller.toggle();
    await flush();
    t.helpers[0]!.exit(1);
    await flush();
    expect(t.controller.on).toBe(false);
    expect(t.notices).toEqual(["The pointer helper stopped."]);
    expect(t.events.some((e) => e.event === "gaze_helper_failed")).toBe(true);
  });

  it("keeps moving the pointer while a slow lookup is still out, one lookup at a time", async () => {
    const t = await live();
    t.helper.holdNear = true;
    await look(t, { x: 100, y: 100 });
    t.clock.t += 200;
    await look(t, { x: 300, y: 100 });
    t.clock.t += 200;
    await look(t, { x: 500, y: 100 });
    expect(t.helper.pointer).toEqual({ x: 500, y: 100 });
    expect(t.helper.written.filter((l) => l.includes(" near "))).toHaveLength(1);
  });

  it("turns off when any overlay fails", async () => {
    const t = await live();
    t.secondary.onFailed("render process gone: crashed");
    expect(t.controller.on).toBe(false);
    expect(t.notices).toEqual(["The gaze overlay stopped."]);
  });

  it("turns off when calibration fails, with the page's error scrubbed of the profile folder", async () => {
    const t = setup({ calibration: null });
    t.controller.toggle();
    await flush();
    for (const overlay of t.overlays) overlay.emit("cursor:ready", {});
    t.overlays[0]!.emit("cursor:calibrate-failed", { error: `No face near ${PROFILE}\\x` });
    expect(t.controller.on).toBe(false);
    expect(t.notices).toEqual(["No face near <profile>\\x"]);
  });

  it("ignores a malformed point from the page", async () => {
    const t = await live();
    t.tracker.emit("cursor:point", { at: { x: "1", y: 2 } });
    await flush();
    expect(t.events).toContainEqual({ level: "warn", event: "gaze_message_invalid", data: { channel: "cursor:point" } });
    expect(t.helper.written.filter((l) => l.includes(" move "))).toEqual([]);
  });

  it("logs lookup counts and timings when it stops, never what the helper found", async () => {
    const t = await live();
    t.helper.items = [BUTTON];
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -991, y: 91 });
    t.controller.toggle();
    expect(t.events.find((e) => e.event === "gaze_cursor_stats")?.data).toMatchObject({ lookups: 1, lookupMsMax: 5 });
    expect(JSON.stringify(t.events)).not.toContain("Button");
  });

  it("aim test: no microphone or keyword worker, no idle timeout, and Space clicks through the cue", async () => {
    const t = await live({ aimTest: true });
    expect(t.workers).toEqual([]);
    expect(t.tracker.last("cursor:init")).toEqual({ calibration: FIT, mic: false });
    expect(t.aimWindows).toHaveLength(2);
    for (const w of t.aimWindows) w.emit("aim:ready", {});
    const primary = t.aimWindows.find((w) => w.display.primary)!;
    await look(t, { x: 100, y: 100 });
    // The first Space starts the run; the second asks for a click.
    primary.emit("aim:key", { key: "space" });
    primary.emit("aim:key", { key: "space" });
    await flush();
    expect(t.tracker.drawn?.cue).not.toBeNull();
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual(["click"]);
    t.clock.t += IDLE_MS * 10;
    t.tick();
    expect(t.controller.on).toBe(true);
    expect(t.tracker.drawn?.pill).toBe("Aim test · Esc or Ctrl+Alt+G to end");
  });
});

describe("CursorController with external commands (the voice controller owns speech)", () => {
  /** The head rests on BUTTON (snapped); returns the clock at the last frame on it. */
  async function restOnButton(t: Live): Promise<number> {
    t.helper.items = [BUTTON];
    await look(t, { x: -990, y: 90 });
    await look(t, { x: -991, y: 91 });
    return t.clock.t;
  }
  /** 98 px from the button's rectangle: a wobble, well inside CUE_ESCAPE_PX. */
  const WOBBLE: Point = { x: -890, y: 170 };
  const BUTTON_CENTRE = { x: -988, y: 112 };

  it("needs no keyword worker or model, turns the tracker's microphone off, and shows the head-pointer pill", async () => {
    const t = await live({ commands: "external" });
    expect(t.workers).toEqual([]);
    expect(t.downloads).not.toContain(KWS_MODEL.id);
    expect(t.tracker.last("cursor:init")).toEqual({ calibration: FIT, mic: false });
    await look(t, { x: 100, y: 100 });
    expect(t.tracker.drawn?.pill).toBe("Head pointer on · say click it · Ctrl+Alt+G to stop");
  });

  it("never turns off by itself (the coordinator owns idle)", async () => {
    const t = await live({ commands: "external" });
    await look(t, { x: 100, y: 100 });
    t.clock.t += IDLE_MS * 10;
    t.tick();
    expect(t.controller.on).toBe(true);
  });

  it("refuses a command when gaze is off or there is no pointer yet, and in keyword mode", async () => {
    const off = setup({ commands: "external" });
    expect(off.controller.command("click", off.clock.t)).toBe(false);
    const t = await live({ commands: "external" });
    expect(t.controller.command("click", t.clock.t)).toBe(false); // on, but no face frame yet
    const keywords = await live();
    await look(keywords, { x: 100, y: 100 });
    expect(keywords.controller.command("click", keywords.clock.t)).toBe(false);
  });

  it("clicks where the pointer was PRE_SPEECH_MS before the phrase began, not where the head drifted while speaking", async () => {
    const t = await live({ commands: "external" });
    const restedAt = await restOnButton(t);
    await look(t, WOBBLE);
    await look(t, WOBBLE);
    await look(t, WOBBLE);
    // The phrase began just after the last frame on the button; it is recognised three frames later.
    expect(t.controller.command("click", restedAt + PRE_SPEECH_MS)).toBe(true);
    await flush();
    expect(t.secondary.drawn?.cue).toEqual({ rect: { x: 920, y: 97, w: 24, h: 24 }, ms: 500, id: 1 });
    // the pointer goes to the cue's target at once and stays there
    expect(t.helper.pointer).toEqual(BUTTON_CENTRE);
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual(["click"]);
    expect(t.helper.pointer).toEqual(BUTTON_CENTRE);
  });

  it("keeps the pointer on the target while the cue shows, however the head wobbles, and still clicks", async () => {
    const t = await live({ commands: "external" });
    const restedAt = await restOnButton(t);
    expect(t.controller.command("click", restedAt + PRE_SPEECH_MS)).toBe(true);
    await flush();
    for (const at of [WOBBLE, { x: -1100, y: 60 }, { x: -950, y: 200 }, WOBBLE]) {
      await look(t, at);
      expect(t.helper.pointer).toEqual(BUTTON_CENTRE);
    }
    expect(t.events.some((e) => e.event === "gaze_action" && e.data.reason === "cancelled")).toBe(false);
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual(["click"]);
  });

  it(`cancels the click only when the gaze point is more than CUE_ESCAPE_PX (${CUE_ESCAPE_PX}) from the target`, async () => {
    const t = await live({ commands: "external" });
    const restedAt = await restOnButton(t);
    expect(t.controller.command("click", restedAt + PRE_SPEECH_MS)).toBe(true);
    await flush();
    await look(t, { x: -976 + CUE_ESCAPE_PX - 1, y: 112 }); // just inside
    expect(t.events.some((e) => e.event === "gaze_action" && e.data.reason === "cancelled")).toBe(false);
    await look(t, { x: -976 + CUE_ESCAPE_PX + 20, y: 112 }); // past it
    expect(t.events).toContainEqual({ level: "info", event: "gaze_action", data: { command: "click", ok: false, reason: "cancelled" } });
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual([]);
  });

  it("cancelCue() (a spoken cancel) drops a waiting click and does nothing otherwise", async () => {
    const t = await live({ commands: "external" });
    const restedAt = await restOnButton(t);
    t.controller.cancelCue(); // nothing waiting
    expect(t.events.some((e) => e.event === "gaze_action")).toBe(false);
    expect(t.controller.command("click", restedAt + PRE_SPEECH_MS)).toBe(true);
    await flush();
    t.controller.cancelCue();
    await flush();
    expect(t.events).toContainEqual({ level: "info", event: "gaze_action", data: { command: "click", ok: false, reason: "cancelled" } });
    expect(t.secondary.drawn?.cue).toBeNull();
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual([]);
  });

  it("still cancels when the hand takes the mouse during the cue", async () => {
    const t = await live({ commands: "external" });
    const restedAt = await restOnButton(t);
    expect(t.controller.command("click", restedAt + PRE_SPEECH_MS)).toBe(true);
    await flush();
    t.helper.pointer = { x: 300, y: 300 };
    await look(t, { x: -991, y: 92 });
    expect(t.events).toContainEqual({ level: "info", event: "gaze_action", data: { command: "click", ok: false, reason: "cancelled" } });
    t.advance(500);
    await flush();
    expect(t.helper.acts).toEqual([]);
  });

  it("uses the oldest kept pointer when the phrase began before any history", async () => {
    const t = await live({ commands: "external" });
    await restOnButton(t);
    expect(t.controller.command("right", 0)).toBe(true);
    await flush();
    // the oldest frame came before the first lookup answered: a plain box around the raw point
    expect(t.secondary.drawn?.cue?.rect).toEqual({ x: 906, y: 63, w: 48, h: 48 });
  });
});
