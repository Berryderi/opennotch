import { describe, expect, it, vi } from "vitest";
import type { Calibration } from "../src/core/gaze/calibration";
import { CALIBRATION_VERSION } from "../src/core/gaze/calibrationVersion";
import { summarise, type AimTargetResult } from "../src/core/gaze/aim";
import type { DesktopIcon } from "../src/core/gaze/icons";
import { KEYWORD, type KwsReply, type KwsRequest, type KwsWorkerHandle } from "../src/core/gaze/keyword";
import { FACE_MODEL, KWS_MODEL } from "../src/core/gaze/models";
import type { MainToPage, PageToMain } from "../src/core/gaze/protocol";
import type { Logger } from "../src/core/log";
import type { VoiceModel } from "../src/core/voiceModel";
import { GazeController, type GazeControllerDeps, type OverlayPort } from "../src/gaze/controller";

const SCREEN = { width: 1920, height: 1080 };
const IDLE_MS = 30_000;
const PROFILE = "C:\\Users\\casey";
const ICONS: DesktopIcon[] = [
  { name: "Notes", path: "C:\\Users\\casey\\Desktop\\Notes.lnk", x: 40, y: 40, w: 48, h: 48 },
  { name: "Recycle Bin", path: "::{645FF040-5081-101B-9F08-00AA002F954E}", x: 40, y: 140, w: 48, h: 48 },
];
const FIT = { mean: [0, 0], std: [1, 1], wx: [1, 0, 0], wy: [0, 1, 0] };
const CALIBRATION: Calibration = { version: CALIBRATION_VERSION, fit: FIT, screen: SCREEN };
const ON_PILL = "Gaze on · say open it · Ctrl+Alt+G to stop";

class FakeOverlay implements OverlayPort {
  sent: [keyof MainToPage, unknown][] = [];
  closed = false;
  private listeners = new Map<string, (raw: unknown) => void>();
  constructor(readonly onFailed: (error: string) => void) {}
  send<K extends keyof MainToPage>(channel: K, payload: MainToPage[K]): void {
    this.sent.push([channel, payload]);
  }
  on(channel: keyof PageToMain, listener: (raw: unknown) => void): void {
    this.listeners.set(channel, listener);
  }
  close(): void {
    this.closed = true;
  }
  emit(channel: keyof PageToMain, raw: unknown): void {
    this.listeners.get(channel)?.(raw);
  }
  channels(): string[] {
    return this.sent.map(([c]) => c);
  }
  last<K extends keyof MainToPage>(channel: K): MainToPage[K] | undefined {
    return this.sent.filter(([c]) => c === channel).at(-1)?.[1] as MainToPage[K] | undefined;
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

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
  reject(err: Error): void;
}
function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

interface Setup {
  calibration?: Calibration | null;
  missing?: VoiceModel[];
  openPath?: (p: string) => Promise<string>;
  aimTest?: boolean;
  saveAimResult?: (fileName: string, record: unknown) => void;
  barVisible?: () => boolean;
}

function setup(opts: Setup = {}) {
  const events: { level: string; event: string; data: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data = {}) => events.push({ level: "info", event, data }),
    warn: (event, data = {}) => events.push({ level: "warn", event, data }),
    error: (event, data = {}) => events.push({ level: "error", event, data }),
  };
  const clock = { t: 1_000, ticks: new Set<() => void>() };
  const overlays: FakeOverlay[] = [];
  const workers: FakeWorker[] = [];
  const downloads = new Map<string, Deferred>();
  const missing = new Set((opts.missing ?? []).map((m) => m.id));
  const saved: Calibration[] = [];
  const changes: boolean[] = [];
  const openPath = vi.fn(opts.openPath ?? (async () => ""));
  const run = vi.fn();
  const readIcons = vi.fn(async () => ICONS);
  const aimSaves: { fileName: string; record: unknown }[] = [];
  const notices: string[] = [];
  const removeCorruptFiles = vi.fn(async (_model: VoiceModel): Promise<string[]> => []);
  const screen = vi.fn(() => SCREEN);
  const deps: GazeControllerDeps = {
    log,
    aimTest: opts.aimTest ?? false,
    hotkey: "Control+Alt+G",
    idleMs: IDLE_MS,
    profileDir: PROFILE,
    now: () => clock.t,
    every: (_ms, fn) => {
      clock.ticks.add(fn);
      return () => clock.ticks.delete(fn);
    },
    screen,
    readIcons,
    modelReady: (model) => !missing.has(model.id),
    downloadModel: (model) => {
      const d = deferred();
      downloads.set(model.id, d);
      return d.promise.then(() => void missing.delete(model.id));
    },
    removeCorruptFiles,
    createOverlay: (onFailed) => {
      const o = new FakeOverlay(onFailed);
      overlays.push(o);
      return o;
    },
    spawnKeywordWorker: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    opener: { openPath, run },
    loadCalibration: () => (opts.calibration === undefined ? CALIBRATION : opts.calibration),
    saveCalibration: (cal) => void saved.push(cal),
    saveAimResult: opts.saveAimResult ?? ((fileName, record) => void aimSaves.push({ fileName, record })),
    onChange: (on) => void changes.push(on),
    notify: (text) => void notices.push(text),
    barVisible: opts.barVisible ?? (() => false),
  };
  const controller = new GazeController(deps);
  const tick = (ms: number) => {
    clock.t += ms;
    for (const fn of [...clock.ticks]) fn();
  };
  const logged = (event: string) => events.filter((e) => e.event === event).map((e) => e.data);
  return { controller, deps, events, logged, clock, tick, overlays, workers, downloads, saved, changes, openPath, run, readIcons, aimSaves, notices, removeCorruptFiles, screen };
}

/** Toggles on with a saved calibration and walks the page through ready → re-centred ("on"). */
async function turnOn(s: ReturnType<typeof setup>): Promise<FakeOverlay> {
  s.controller.toggle();
  await flush();
  const overlay = s.overlays[0]!;
  overlay.emit("gaze:ready", {});
  overlay.emit("gaze:recentred", { offset: { x: 0, y: 0 } });
  return overlay;
}

describe("GazeController: turning on", () => {
  it("starts everything, then talks to the page only once it says it is ready", async () => {
    const s = setup({ calibration: null });
    s.controller.toggle();
    expect(s.controller.on).toBe(true);
    expect(s.changes).toEqual([true]);
    expect(s.logged("gaze_on")).toHaveLength(1);
    expect(s.readIcons).toHaveBeenCalledTimes(1);
    await flush();
    expect(s.overlays).toHaveLength(1);
    expect(s.workers).toHaveLength(1);
    expect(s.overlays[0]!.sent).toEqual([]);

    s.overlays[0]!.emit("gaze:ready", {});
    const overlay = s.overlays[0]!;
    expect(overlay.last("gaze:init")).toEqual({ screen: { w: SCREEN.width, h: SCREEN.height }, calibration: null, aimTest: false });
    expect(overlay.last("gaze:pill")).toEqual({ text: ON_PILL });
    expect(overlay.last("gaze:icons")).toEqual({ icons: ICONS });
    // No calibration yet: first use calibrates.
    expect(overlay.channels()).toContain("gaze:calibrate");
    expect(overlay.channels()).not.toContain("gaze:recentre");
    expect(overlay.channels().indexOf("gaze:init")).toBe(0);
  });

  it("with a calibration made on this screen size: sends it and re-centres", async () => {
    const s = setup();
    s.controller.toggle();
    await flush();
    s.overlays[0]!.emit("gaze:ready", {});
    expect(s.overlays[0]!.last("gaze:init")?.calibration).toEqual(FIT);
    expect(s.overlays[0]!.channels()).toContain("gaze:recentre");
    expect(s.overlays[0]!.channels()).not.toContain("gaze:calibrate");
  });

  it("a calibration made on a different screen size counts as none", async () => {
    const s = setup({ calibration: { ...CALIBRATION, screen: { width: 1280, height: 720 } } });
    s.controller.toggle();
    await flush();
    s.overlays[0]!.emit("gaze:ready", {});
    expect(s.overlays[0]!.last("gaze:init")?.calibration).toBeNull();
    expect(s.overlays[0]!.channels()).toContain("gaze:calibrate");
  });

  it("icons read after the page is ready are sent when they arrive", async () => {
    const s = setup();
    let finish!: (icons: DesktopIcon[]) => void;
    s.readIcons.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    s.controller.toggle();
    await flush();
    s.overlays[0]!.emit("gaze:ready", {});
    expect(s.overlays[0]!.channels()).not.toContain("gaze:icons");
    finish(ICONS);
    await flush();
    expect(s.overlays[0]!.last("gaze:icons")).toEqual({ icons: ICONS });
  });

  it("downloads missing models first; the overlay waits for the face model, the pill says so until the keyword model is in", async () => {
    const s = setup({ missing: [FACE_MODEL, KWS_MODEL] });
    s.controller.toggle();
    await flush();
    expect([...s.downloads.keys()].sort()).toEqual([FACE_MODEL.id, KWS_MODEL.id].sort());
    expect(s.overlays).toHaveLength(0);

    s.downloads.get(FACE_MODEL.id)!.resolve();
    await flush();
    expect(s.overlays).toHaveLength(1);
    expect(s.workers).toHaveLength(0);
    s.overlays[0]!.emit("gaze:ready", {});
    expect(s.overlays[0]!.last("gaze:pill")).toEqual({ text: "Downloading gaze models…" });

    s.downloads.get(KWS_MODEL.id)!.resolve();
    await flush();
    expect(s.workers).toHaveLength(1);
    expect(s.overlays[0]!.last("gaze:pill")).toEqual({ text: ON_PILL });
  });

  it("does not time out while the keyword model downloads: the idle clock starts once 'open it' can be heard", async () => {
    const s = setup({ missing: [KWS_MODEL] });
    await turnOn(s);
    s.tick(IDLE_MS * 3);
    expect(s.controller.on).toBe(true);
    s.downloads.get(KWS_MODEL.id)!.resolve();
    await flush();
    s.tick(IDLE_MS - 1_000);
    expect(s.controller.on).toBe(true);
    s.tick(1_000);
    expect(s.controller.on).toBe(false);
    expect(s.logged("gaze_off")).toEqual([{ reason: "idle" }]);
  });

  it("a failed download turns gaze mode off and says why in the log", async () => {
    const s = setup({ missing: [KWS_MODEL] });
    s.controller.toggle();
    await flush();
    expect(s.overlays).toHaveLength(1);
    s.downloads.get(KWS_MODEL.id)!.reject(new Error("HTTP 404"));
    await flush();
    expect(s.controller.on).toBe(false);
    expect(s.changes).toEqual([true, false]);
    expect(s.overlays[0]!.closed).toBe(true);
    expect(s.logged("gaze_models_failed")).toEqual([{ error: "Error: HTTP 404" }]);
    expect(s.logged("gaze_off")).toEqual([{ reason: "error" }]);
  });

  it("one download per model even when gaze mode is toggled off and on while it runs", async () => {
    const s = setup({ missing: [FACE_MODEL] });
    const download = vi.spyOn(s.deps, "downloadModel");
    s.controller.toggle();
    s.controller.toggle();
    s.controller.toggle();
    await flush();
    expect(download).toHaveBeenCalledTimes(1);
    s.downloads.get(FACE_MODEL.id)!.resolve();
    await flush();
    // Only the session that is still on gets an overlay.
    expect(s.overlays).toHaveLength(1);
  });

  it("toggled off before the model arrives: no overlay is created afterwards", async () => {
    const s = setup({ missing: [FACE_MODEL] });
    s.controller.toggle();
    s.controller.toggle();
    s.downloads.get(FACE_MODEL.id)!.resolve();
    await flush();
    expect(s.overlays).toHaveLength(0);
    expect(s.logged("gaze_off")).toEqual([{ reason: "toggle" }]);
  });
});

describe("GazeController: opening", () => {
  it("'open it' with a highlighted icon opens exactly that path, then gaze mode turns off", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    overlay.emit("gaze:highlight", { path: ICONS[0]!.path });
    s.workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    await flush();
    expect(s.openPath).toHaveBeenCalledWith(ICONS[0]!.path);
    expect(s.controller.on).toBe(false);
    expect(overlay.closed).toBe(true);
    expect(s.workers[0]!.killed).toBe(true);
    expect(s.logged("gaze_open")).toEqual([{ ok: true, kind: "file" }]);
    expect(s.logged("gaze_off")).toEqual([{ reason: "opened" }]);
    expect(JSON.stringify(s.events)).not.toContain("Notes");
  });

  it("a virtual item opens through explorer.exe", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    overlay.emit("gaze:highlight", { path: ICONS[1]!.path });
    s.workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    await flush();
    expect(s.run).toHaveBeenCalledWith({ file: "explorer.exe", args: [`shell:${ICONS[1]!.path}`] });
    expect(s.logged("gaze_open")).toEqual([{ ok: true, kind: "virtual" }]);
  });

  it("a failed open keeps gaze mode on, and its error never carries the path or the profile folder", async () => {
    const s = setup({ openPath: async (p) => `Could not open ${p} (see c:\\users\\casey\\AppData\\x.log)` });
    const overlay = await turnOn(s);
    overlay.emit("gaze:highlight", { path: ICONS[0]!.path });
    s.workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    await flush();
    expect(s.controller.on).toBe(true);
    expect(overlay.closed).toBe(false);
    const [logged] = s.logged("gaze_open");
    expect(logged).toMatchObject({ ok: false, kind: "file" });
    const pill = overlay.last("gaze:pill")!.text;
    for (const text of [String(logged!.error), pill]) {
      expect(text).toContain("Could not open");
      expect(text.toLowerCase()).not.toContain("casey");
      expect(text).not.toContain("Notes");
    }
    // The error shows for a while, then the pill goes back to its usual line.
    s.tick(5_000);
    expect(overlay.last("gaze:pill")).toEqual({ text: ON_PILL });
  });

  it("a highlight that is not one of the icons sent is ignored: nothing opens", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    await flush(); // icons sent
    overlay.emit("gaze:highlight", { path: "C:\\Windows\\System32\\cmd.exe" });
    expect(s.logged("gaze_payload_invalid")).toEqual([{ channel: "gaze:highlight" }]);
    s.workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    await flush();
    expect(s.openPath).not.toHaveBeenCalled();
    expect(s.run).not.toHaveBeenCalled();
    expect(overlay.last("gaze:pill")).toEqual({ text: "Nothing highlighted" });
    expect(s.controller.on).toBe(true);
  });
});

describe("GazeController: turning off", () => {
  it("the hotkey again turns it off and destroys the overlay", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    s.controller.toggle();
    expect(overlay.closed).toBe(true);
    expect(s.workers[0]!.killed).toBe(true);
    expect(s.logged("gaze_off")).toEqual([{ reason: "toggle" }]);
    expect(s.changes).toEqual([true, false]);
    expect(s.clock.ticks.size).toBe(0);
  });

  it("no 'open it' for gazeIdleMs: off by itself, overlay destroyed, worker killed, timer cleared", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    s.tick(IDLE_MS - 1_000);
    expect(s.controller.on).toBe(true);
    s.tick(1_000);
    expect(s.controller.on).toBe(false);
    expect(overlay.closed).toBe(true);
    expect(s.workers[0]!.killed).toBe(true);
    expect(s.clock.ticks.size).toBe(0);
    expect(s.logged("gaze_off")).toEqual([{ reason: "idle" }]);
  });

  it("the session locking turns it off: overlay destroyed, worker killed, timer cleared", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    s.controller.locked();
    expect(s.controller.on).toBe(false);
    expect(overlay.closed).toBe(true);
    expect(s.workers[0]!.killed).toBe(true);
    expect(s.clock.ticks.size).toBe(0);
    expect(s.logged("gaze_off")).toEqual([{ reason: "locked" }]);
    expect(s.changes).toEqual([true, false]);
  });

  it("a page error (camera, model, mic) turns it off with a generic message", async () => {
    const s = setup();
    s.controller.toggle();
    await flush();
    s.overlays[0]!.emit("gaze:error", { stage: "camera", error: `NotReadableError at ${PROFILE}\\cam` });
    expect(s.controller.on).toBe(false);
    expect(s.overlays[0]!.closed).toBe(true);
    expect(s.logged("gaze_off")).toEqual([{ reason: "error" }]);
    expect(JSON.stringify(s.events).toLowerCase()).not.toContain("casey");
  });

  it("the overlay page failing to load turns it off", async () => {
    const s = setup();
    s.controller.toggle();
    await flush();
    s.overlays[0]!.onFailed("ERR_FILE_NOT_FOUND");
    expect(s.controller.on).toBe(false);
    expect(s.overlays[0]!.closed).toBe(true);
  });

  it("the keyword worker dying turns it off", async () => {
    const s = setup();
    await turnOn(s);
    s.workers[0]!.exit(1);
    expect(s.controller.on).toBe(false);
    expect(s.overlays[0]!.closed).toBe(true);
  });

  it("stop() on quit destroys the overlay and kills the worker", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    s.controller.stop();
    expect(overlay.closed).toBe(true);
    expect(s.workers[0]!.killed).toBe(true);
    expect(s.controller.on).toBe(false);
  });
});

describe("GazeController: page messages", () => {
  it("drops and logs an invalid payload", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    overlay.emit("gaze:highlight", { path: 5 });
    overlay.emit("gaze:audio", [0, 0, 0]);
    overlay.emit("gaze:recentred", { offset: { x: "a" } });
    expect(s.logged("gaze_message_invalid").map((d) => d.channel)).toEqual(["gaze:highlight", "gaze:audio", "gaze:recentred"]);
    expect(s.workers[0]!.posted).toEqual([]);
  });

  it("forwards valid microphone batches to the keyword worker", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    const samples = new Float32Array(1600);
    overlay.emit("gaze:audio", samples);
    expect(s.workers[0]!.posted).toEqual([{ samples }]);
  });

  it("saves a new calibration, then re-centres", async () => {
    const s = setup({ calibration: null });
    s.controller.toggle();
    await flush();
    const overlay = s.overlays[0]!;
    overlay.emit("gaze:ready", {});
    overlay.emit("gaze:calibrated", { calibration: CALIBRATION });
    expect(s.saved).toEqual([CALIBRATION]);
    expect(overlay.channels().at(-1)).toBe("gaze:recentre");
  });

  it("a failed calibration turns it off", async () => {
    const s = setup({ calibration: null });
    s.controller.toggle();
    await flush();
    s.overlays[0]!.emit("gaze:ready", {});
    s.overlays[0]!.emit("gaze:calibrate-failed", { error: "Couldn't see your face well enough." });
    expect(s.controller.on).toBe(false);
    expect(s.overlays[0]!.closed).toBe(true);
  });

  it("logs a re-centre, and whether it saw a face (a zero offset means no samples)", async () => {
    const s = setup();
    await turnOn(s);
    expect(s.logged("gaze_recentred")).toEqual([{ x: 0, y: 0, noFace: true }]);
  });

  it("'Recalibrate gaze' while on runs the calibration on the page", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    s.controller.recalibrate();
    expect(overlay.channels().at(-1)).toBe("gaze:calibrate");
    expect(s.overlays).toHaveLength(1);
  });

  it("'Recalibrate gaze' while off turns gaze mode on and calibrates", async () => {
    const s = setup();
    s.controller.recalibrate();
    expect(s.controller.on).toBe(true);
    await flush();
    s.overlays[0]!.emit("gaze:ready", {});
    expect(s.overlays[0]!.channels()).toContain("gaze:calibrate");
  });
});

describe("GazeController: aim test (--gaze-aim-test)", () => {
  const AIM_PILL = "Aim test · Esc or Ctrl+Alt+G to end";
  const NOT_SAVED_PILL = "Aim test · last run NOT saved (see the log) · Esc or Ctrl+Alt+G to end";
  // Two icons: pickTargets gives [0, 1] (sorted by x then y).
  const results: AimTargetResult[] = [
    { target: 0, hit: true, ms: 2400, timedOut: false },
    { target: 1, hit: false, ms: null, timedOut: true },
  ];
  const payload = { summary: summarise(results, 0), results };

  it("never touches the microphone: no keyword model, no keyword worker; the page is told it is the aim test", async () => {
    const s = setup({ aimTest: true, missing: [KWS_MODEL] });
    const overlay = await turnOn(s);
    expect(s.downloads.has(KWS_MODEL.id)).toBe(false);
    expect(s.workers).toHaveLength(0);
    expect(overlay.last("gaze:init")?.aimTest).toBe(true);
    expect(overlay.last("gaze:pill")).toEqual({ text: AIM_PILL });
    expect(s.logged("gaze_kws_ready")).toEqual([]);
  });

  it("does not time out while a run waits on Space presses", async () => {
    const s = setup({ aimTest: true });
    await turnOn(s);
    s.tick(IDLE_MS * 10);
    expect(s.controller.on).toBe(true);
  });

  it("saves a valid result to the logs folder, numbered per run, and logs the summary", async () => {
    const s = setup({ aimTest: true });
    const overlay = await turnOn(s);
    await flush();
    s.clock.t = Date.parse("2026-09-27T08:15:30.123Z");
    overlay.emit("gaze:aim-result", payload);
    overlay.emit("gaze:aim-result", payload);
    expect(s.aimSaves).toHaveLength(2);
    expect(s.aimSaves[0]).toEqual({
      fileName: "gaze-aim-2026-09-27T08-15-30-123Z.json",
      record: { when: "2026-09-27T08:15:30.123Z", type: "aim", kind: "head", run: 1, screen: { w: SCREEN.width, h: SCREEN.height }, summary: payload.summary, results },
    });
    expect((s.aimSaves[1]!.record as { run: number }).run).toBe(2);
    // Main confirms the save on the page (the page itself cannot know).
    expect(overlay.last("gaze:pill")).toEqual({ text: "Aim test · run 2 saved in the logs folder · Esc or Ctrl+Alt+G to end" });
    expect(s.logged("gaze_aim_result")).toEqual([
      { run: 1, ...payload.summary },
      { run: 2, ...payload.summary },
    ]);
  });

  it("refuses a result carrying an icon's name (or anything malformed): nothing saved", async () => {
    const s = setup({ aimTest: true });
    const overlay = await turnOn(s);
    await flush();
    overlay.emit("gaze:aim-result", { ...payload, results: [{ ...results[0], name: ICONS[0]!.name }, results[1]] });
    expect(s.aimSaves).toEqual([]);
    // Why, by field and position: never the page's text (which could carry the name).
    expect(s.logged("gaze_aim_result_invalid")).toEqual([{ reason: "entry", index: 0 }]);
    expect(JSON.stringify(s.events)).not.toContain(ICONS[0]!.name);
    expect(overlay.last("gaze:pill")).toEqual({ text: NOT_SAVED_PILL });
  });

  it("a failed save is logged without the profile folder and shown in the pill", async () => {
    const s = setup({
      aimTest: true,
      saveAimResult: () => {
        throw new Error(`EACCES: open '${PROFILE}\\AppData\\x.json'`);
      },
    });
    const overlay = await turnOn(s);
    await flush();
    overlay.emit("gaze:aim-result", payload);
    expect(s.logged("gaze_aim_save_failed")).toEqual([{ error: "Error: EACCES: open '<profile>\\AppData\\x.json'" }]);
    expect(overlay.last("gaze:pill")).toEqual({ text: NOT_SAVED_PILL });
  });

  it("Esc on the page turns gaze mode off; the app keeps running", async () => {
    const s = setup({ aimTest: true });
    const overlay = await turnOn(s);
    overlay.emit("gaze:aim-command", { command: "end" });
    expect(s.controller.on).toBe(false);
    expect(overlay.closed).toBe(true);
    expect(s.logged("gaze_off")).toEqual([{ reason: "toggle" }]);
  });

  it("C on the page recalibrates, saves the new fit, then re-centres (the page runs the targets after)", async () => {
    const s = setup({ aimTest: true });
    const overlay = await turnOn(s);
    overlay.emit("gaze:aim-command", { command: "recalibrate" });
    expect(overlay.last("gaze:calibrate")).toEqual({});
    const recentres = overlay.channels().filter((c) => c === "gaze:recentre").length;
    overlay.emit("gaze:calibrated", { calibration: CALIBRATION });
    expect(s.saved).toEqual([CALIBRATION]);
    expect(overlay.channels().filter((c) => c === "gaze:recentre").length).toBe(recentres + 1);
  });

  it("an unknown command is refused", async () => {
    const s = setup({ aimTest: true });
    const overlay = await turnOn(s);
    overlay.emit("gaze:aim-command", { command: "open" });
    expect(s.controller.on).toBe(true);
    expect(s.logged("gaze_message_invalid")).toEqual([{ channel: "gaze:aim-command" }]);
  });

  it("in normal gaze mode the aim messages are not listened to", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    await flush();
    overlay.emit("gaze:aim-result", payload);
    overlay.emit("gaze:aim-command", { command: "end" });
    expect(s.aimSaves).toEqual([]);
    expect(s.controller.on).toBe(true);
    expect(overlay.last("gaze:init")?.aimTest).toBe(false);
  });
});

describe("GazeController: telling the user why gaze mode turned off", () => {
  // The overlay is gone by the time these are shown, so they go to the tray (notify) instead.
  const noUnshown = (s: ReturnType<typeof setup>) => expect(s.logged("gaze_message_unshown")).toEqual([]);

  it("a failed calibration: one notice with the page's (scrubbed) reason", async () => {
    const s = setup({ calibration: null });
    s.controller.toggle();
    await flush();
    s.overlays[0]!.emit("gaze:ready", {});
    s.overlays[0]!.emit("gaze:calibrate-failed", { error: `Couldn't see your face well enough (${PROFILE}\\x).` });
    expect(s.notices).toEqual(["Couldn't see your face well enough (<profile>\\x)."]);
    noUnshown(s);
  });

  it.each([
    ["camera", "Couldn't start the camera."],
    ["model", "Face tracking stopped."],
    ["mic", "Couldn't start the microphone."],
  ] as const)("a %s error from the page: one generic notice", async (stage, text) => {
    const s = setup();
    s.controller.toggle();
    await flush();
    s.overlays[0]!.emit("gaze:error", { stage, error: `boom at ${PROFILE}` });
    expect(s.notices).toEqual([text]);
    noUnshown(s);
  });

  it("a failed model download: one notice", async () => {
    const s = setup({ missing: [FACE_MODEL] });
    s.controller.toggle();
    await flush();
    s.downloads.get(FACE_MODEL.id)!.reject(new Error("fetch failed"));
    await flush();
    expect(s.controller.on).toBe(false);
    expect(s.notices).toEqual(["Couldn't download the gaze models. Check the internet connection, then try again."]);
    noUnshown(s);
  });

  it("the keyword worker exiting: one notice", async () => {
    const s = setup();
    await turnOn(s);
    s.workers[0]!.exit(1);
    expect(s.notices).toEqual(["The keyword listener stopped."]);
    noUnshown(s);
  });

  it("the overlay failing: one notice", async () => {
    const s = setup();
    s.controller.toggle();
    await flush();
    s.overlays[0]!.onFailed("ERR_FILE_NOT_FOUND");
    expect(s.notices).toEqual(["The gaze overlay stopped."]);
    noUnshown(s);
  });

  it("no notice when the user turns it off, it times out, or an icon opens", async () => {
    const toggled = setup();
    await turnOn(toggled);
    toggled.controller.toggle();

    const idle = setup();
    await turnOn(idle);
    idle.tick(IDLE_MS);

    const opened = setup();
    const overlay = await turnOn(opened);
    overlay.emit("gaze:highlight", { path: ICONS[0]!.path });
    opened.workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    await flush();

    for (const s of [toggled, idle, opened]) {
      expect(s.controller.on).toBe(false);
      expect(s.notices).toEqual([]);
    }
  });

  it("an error that keeps gaze mode on stays in the pill, not a notice", async () => {
    const s = setup({ openPath: async () => "Access is denied." });
    const overlay = await turnOn(s);
    overlay.emit("gaze:highlight", { path: ICONS[0]!.path });
    s.workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    await flush();
    expect(s.controller.on).toBe(true);
    expect(overlay.last("gaze:pill")).toEqual({ text: "Access is denied." });
    expect(s.notices).toEqual([]);
  });
});

describe("GazeController: the launcher bar is open", () => {
  it("ignores 'open it' heard while the bar is visible (the user is talking to the bar)", async () => {
    let bar = true;
    const s = setup({ barVisible: () => bar });
    const overlay = await turnOn(s);
    overlay.emit("gaze:highlight", { path: ICONS[0]!.path });
    s.workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    await flush();
    expect(s.openPath).not.toHaveBeenCalled();
    expect(s.controller.on).toBe(true);
    expect(overlay.last("gaze:pill")).toEqual({ text: ON_PILL });
    expect(s.logged("gaze_keyword_ignored")).toEqual([{ reason: "bar" }]);

    // Bar closed again: "open" works as usual.
    bar = false;
    s.workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    await flush();
    expect(s.openPath).toHaveBeenCalledWith(ICONS[0]!.path);
  });
});

describe("GazeController: a part that throws while starting", () => {
  // A throw inside a promise callback would otherwise be an unhandled rejection, with gaze mode left "on".
  it("the overlay cannot be created: gaze mode turns off, says so, and logs the (scrubbed) cause", async () => {
    const s = setup();
    s.deps.createOverlay = () => {
      throw new Error(`Cannot create window (${PROFILE}\\AppData\\x)`);
    };
    s.controller.toggle();
    await flush();
    expect(s.controller.on).toBe(false);
    expect(s.changes).toEqual([true, false]);
    expect(s.clock.ticks.size).toBe(0);
    expect(s.logged("gaze_start_failed")).toEqual([{ part: "overlay", error: "Error: Cannot create window (<profile>\\AppData\\x)" }]);
    expect(s.logged("gaze_off")).toEqual([{ reason: "error" }]);
    expect(s.notices).toEqual(["The gaze overlay stopped."]);
  });

  it("the keyword worker cannot be spawned (dist/kwsWorker.js missing): gaze mode turns off and says so", async () => {
    const s = setup();
    s.deps.spawnKeywordWorker = () => {
      throw new Error("ENOENT: kwsWorker.js");
    };
    s.controller.toggle();
    await flush();
    expect(s.controller.on).toBe(false);
    expect(s.overlays[0]!.closed).toBe(true);
    expect(s.logged("gaze_start_failed")).toEqual([{ part: "keyword", error: "Error: ENOENT: kwsWorker.js" }]);
    expect(s.notices).toEqual(["The keyword listener stopped."]);
  });

  it("a throw after the user already turned gaze mode off changes nothing", async () => {
    const s = setup({ missing: [FACE_MODEL] });
    s.deps.createOverlay = () => {
      throw new Error("boom");
    };
    s.controller.toggle();
    await flush();
    s.controller.toggle();
    s.downloads.get(FACE_MODEL.id)!.resolve();
    await flush();
    expect(s.changes).toEqual([true, false]);
    expect(s.logged("gaze_off")).toEqual([{ reason: "toggle" }]);
    expect(s.notices).toEqual([]);
  });
});

describe("GazeController: a model that is the right size but will not load", () => {
  it("the keyword worker cannot load its model: the keyword model's damaged files are removed, so the next start downloads them", async () => {
    const s = setup();
    s.removeCorruptFiles.mockResolvedValueOnce(["tokens.txt"]);
    await turnOn(s);
    s.workers[0]!.reply({ type: "error", error: `keyword model failed to load: ${PROFILE}\\x` });
    await flush();
    expect(s.controller.on).toBe(false);
    expect(s.removeCorruptFiles.mock.calls).toEqual([[KWS_MODEL]]);
    expect(s.logged("gaze_model_checked")).toEqual([{ model: KWS_MODEL.id, removed: ["tokens.txt"] }]);
  });

  it("the page's face model stops: the face model's damaged files are removed", async () => {
    const s = setup();
    s.controller.toggle();
    await flush();
    s.overlays[0]!.emit("gaze:error", { stage: "model", error: "RuntimeError: unreachable" });
    await flush();
    expect(s.removeCorruptFiles.mock.calls).toEqual([[FACE_MODEL]]);
    expect(s.logged("gaze_model_checked")).toEqual([{ model: FACE_MODEL.id, removed: [] }]);
  });

  it("camera and microphone errors do not touch the models", async () => {
    for (const stage of ["camera", "mic"] as const) {
      const s = setup();
      s.controller.toggle();
      await flush();
      s.overlays[0]!.emit("gaze:error", { stage, error: "NotAllowedError" });
      await flush();
      expect(s.removeCorruptFiles).not.toHaveBeenCalled();
    }
  });

  it("a failed check is logged without the profile folder", async () => {
    const s = setup();
    s.removeCorruptFiles.mockRejectedValueOnce(new Error(`EBUSY: ${PROFILE}\\AppData\\face_landmarker.task`));
    s.controller.toggle();
    await flush();
    s.overlays[0]!.emit("gaze:error", { stage: "model", error: "x" });
    await flush();
    expect(s.logged("gaze_model_check_failed")).toEqual([{ model: FACE_MODEL.id, error: "Error: EBUSY: <profile>\\AppData\\face_landmarker.task" }]);
  });
});

describe("GazeController: work per event", () => {
  it("does not look up the screen or the calibration on every tick (only turning on needs them)", async () => {
    const s = setup();
    const load = vi.spyOn(s.deps, "loadCalibration");
    await turnOn(s);
    s.screen.mockClear();
    load.mockClear();
    for (let i = 0; i < 10; i++) s.tick(1_000);
    expect(s.screen).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(s.controller.on).toBe(true);
  });
});

describe("GazeController: the overlay window is closed", () => {
  it("closed mid-session (Alt+F4 in the aim test, which never times out): gaze mode turns off and says why", async () => {
    const s = setup({ aimTest: true });
    const overlay = await turnOn(s);
    overlay.onFailed("closed");
    expect(s.controller.on).toBe(false);
    expect(s.changes).toEqual([true, false]);
    expect(s.logged("gaze_off")).toEqual([{ reason: "error" }]);
    expect(s.notices).toEqual(["The gaze overlay stopped."]);
  });

  it("closed by gaze mode turning off (the window reports that close too): no notice", async () => {
    const s = setup();
    const overlay = await turnOn(s);
    overlay.close = () => overlay.onFailed("closed");
    s.controller.toggle();
    expect(s.controller.on).toBe(false);
    expect(s.logged("gaze_off")).toEqual([{ reason: "toggle" }]);
    expect(s.notices).toEqual([]);
  });
});

describe("GazeController: the overlay's renderer crashes or hangs", () => {
  // overlay.ts routes render-process-gone and unresponsive to the same callback as a load failure.
  it.each([
    ["calibrating", null],
    ["recentring", CALIBRATION],
  ] as const)("while %s: gaze mode turns off, the worker is killed, the tray unchecks, the user is told", async (_mode, calibration) => {
    const s = setup({ calibration });
    s.controller.toggle();
    await flush();
    const overlay = s.overlays[0]!;
    overlay.emit("gaze:ready", {});
    overlay.onFailed("render process gone: crashed");
    expect(s.controller.on).toBe(false);
    expect(overlay.closed).toBe(true);
    expect(s.workers[0]!.killed).toBe(true);
    expect(s.changes).toEqual([true, false]);
    expect(s.clock.ticks.size).toBe(0);
    expect(s.logged("gaze_off")).toEqual([{ reason: "error" }]);
    expect(s.notices).toEqual(["The gaze overlay stopped."]);
  });
});
