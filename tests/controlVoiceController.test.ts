import { describe, expect, it } from "vitest";
import type { BrainStatus } from "../src/core/control/brain";
import { parseCommand } from "../src/core/control/grammar";
import type { HelperProcess } from "../src/core/control/helper";
import type { ControlDrawPayload, ControlMainToPage, ControlPageToMain } from "../src/core/control/pageProtocol";
import { numberScreens, type ScreenInfo } from "../src/core/control/screens";
import { PLAN_PREVIEW_MS, type OpenResult } from "../src/core/control/executor";
import { SAMPLE_RATE } from "../src/core/voice";
import type { Logger } from "../src/core/log";
import { VoiceController, type VoiceBrain, type VoiceControllerDeps, type VoiceOverlayPort, type VoiceOverlayRole } from "../src/control/voiceController";

const MS_PER_SECOND = 1000;
const IDLE_MS = 300_000;
const BATCH_MS = 100;
const SPEECH_AMPLITUDE = 0.2;
const ROOM_AMPLITUDE = 0.001;
const PROFILE = "C:\\Users\\casey";
/** Longer than the listener's pause, so the phrase ends inside the call. */
const LEAD_SILENCE_MS = 300;
const SPEECH_MS = 700;
const TRAIL_SILENCE_MS = 1100;
const WINDOW_HWND = 100;

/** Screen 1 is the primary display; screen 2 sits to its left. */
const SCREENS: ScreenInfo[] = numberScreens([
  { id: 2, primary: true, bounds: { x: 0, y: 0, w: 1920, h: 1080 }, work: { x: 0, y: 0, w: 1920, h: 1040 } },
  { id: 1, primary: false, bounds: { x: -1920, y: 3, w: 1920, h: 1080 }, work: { x: -1920, y: 3, w: 1920, h: 1040 } },
]);
const ONE_SCREEN: ScreenInfo[] = SCREENS.slice(0, 1);

const WINDOW = { hwnd: WINDOW_HWND, pid: 4321, process: "notepad", title: "Untitled", rect: { x: 0, y: 0, w: 1920, h: 1040 }, minimized: false, maximized: true, elevated: false, foreground: true };

class Timers {
  now = 1_000_000;
  private nextId = 1;
  private timers = new Map<number, { at: number; fn: () => void; every: number | null }>();
  after = (ms: number, fn: () => void): (() => void) => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + ms, fn, every: null });
    return () => void this.timers.delete(id);
  };
  every = (ms: number, fn: () => void): (() => void) => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + ms, fn, every: ms });
    return () => void this.timers.delete(id);
  };
  /** Moves the clock, firing what falls due in time order. */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void; every: number | null }] | null = null;
      for (const entry of this.timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) break;
      const [id, timer] = next;
      this.now = Math.max(this.now, timer.at);
      if (timer.every === null) this.timers.delete(id);
      else timer.at += timer.every;
      timer.fn();
    }
    this.now = end;
  }
}

/** A helper process that answers like a desktop with one front window and no elements. */
class FakeProc implements HelperProcess {
  written: string[] = [];
  killed = false;
  private lineCallback: (line: string) => void = () => {};
  private exitCallbacks: ((code: number | null) => void)[] = [];
  constructor(private readonly foreground: boolean) {
    queueMicrotask(() => this.lineCallback('{"ready":true}'));
  }
  write(line: string): void {
    this.written.push(line);
    const [id, cmd] = line.split(" ");
    const reply = (body: string): void => queueMicrotask(() => this.lineCallback(`{"id":${id},"ok":true${body}}`));
    if (cmd === "wins") reply(`,"windows":[${JSON.stringify({ ...WINDOW, foreground: this.foreground })}]`);
    else if (cmd === "scan") reply(`,"window":${JSON.stringify(WINDOW)},"elements":[],"truncated":false,"ms":1`);
    else if (cmd === "pos") reply(',"x":10,"y":10');
    else reply("");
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
  exit(code: number | null): void {
    for (const callback of this.exitCallbacks) callback(code);
  }
}

class FakeOverlay implements VoiceOverlayPort {
  sent: [keyof ControlMainToPage, unknown][] = [];
  closed = false;
  private listeners = new Map<string, (raw: unknown) => void>();
  constructor(
    readonly screen: ScreenInfo,
    readonly role: VoiceOverlayRole,
    readonly onFailed: (error: string) => void,
    readonly scale = 1,
  ) {}
  send<K extends keyof ControlMainToPage>(channel: K, payload: ControlMainToPage[K]): void {
    this.sent.push([channel, payload]);
  }
  on(channel: keyof ControlPageToMain, listener: (raw: unknown) => void): void {
    this.listeners.set(channel, listener);
  }
  close(): void {
    this.closed = true;
  }
  emit(channel: keyof ControlPageToMain, raw: unknown): void {
    this.listeners.get(channel)?.(raw);
  }
  draws(): ControlDrawPayload[] {
    return this.sent.filter(([c]) => c === "control:draw").map(([, p]) => p as ControlDrawPayload);
  }
  pill(): string | null | undefined {
    return this.draws().at(-1)?.pill?.text;
  }
  inits(): unknown[] {
    return this.sent.filter(([c]) => c === "control:init").map(([, p]) => p);
  }
}

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const samplesFor = (ms: number) => Math.round((ms / MS_PER_SECOND) * SAMPLE_RATE);
function silence(ms: number): Float32Array {
  const next = random(1);
  return Float32Array.from({ length: samplesFor(ms) }, () => (next() * 2 - 1) * ROOM_AMPLITUDE);
}
function burst(ms: number): Float32Array {
  return silence(ms).map((n, i) => {
    const t = i / SAMPLE_RATE;
    return n + SPEECH_AMPLITUDE * (0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t)) * Math.sin(2 * Math.PI * 180 * t);
  });
}

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

interface RigOptions {
  screens?: ScreenInfo[];
  brain?: "off" | { status: BrainStatus; answer?: unknown };
  speechReady?: boolean;
  barVisible?: () => boolean;
  wakeWord?: string | null;
  head?: boolean;
}

function rig(options: RigOptions = {}) {
  const timers = new Timers();
  const events: { level: string; event: string; data?: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data) => void events.push({ level: "info", event, data }),
    warn: (event, data) => void events.push({ level: "warn", event, data }),
    error: (event, data) => void events.push({ level: "error", event, data }),
  };
  const overlays: FakeOverlay[] = [];
  const procs: FakeProc[] = [];
  const transcripts: (string | Error)[] = [];
  const changes: boolean[] = [];
  const notices: string[] = [];
  const opened: string[] = [];
  let helped = 0;
  const pointerCommands: string[] = [];
  let cancelledCue = 0;
  const download = { resolve: () => {}, reject: (_e: Error) => {}, calls: 0 };
  const warmed = { n: 0 };
  let speechReady = options.speechReady ?? true;
  const screens = options.screens ?? SCREENS;

  const brainOption = options.brain ?? "off";
  const brainCalls = { ask: [] as string[], warm: 0, unload: 0 };
  const brain: VoiceBrain | null =
    brainOption === "off"
      ? null
      : {
          ask: async (req) => {
            brainCalls.ask.push(req.user);
            return brainOption.answer;
          },
          status: async () => brainOption.status,
          warm: async () => void brainCalls.warm++,
          unload: async () => void brainCalls.unload++,
        };

  const deps: VoiceControllerDeps = {
    log,
    profileDir: PROFILE,
    now: () => timers.now,
    every: timers.every,
    after: timers.after,
    hotkey: "Control+Alt+G",
    idleMs: IDLE_MS,
    head: options.head ?? false,
    screens: () => screens,
    createOverlay: (screen, role, onFailed) => {
      const overlay = new FakeOverlay(screen, role, onFailed);
      overlays.push(overlay);
      return overlay;
    },
    spawnHelper: () => {
      const proc = new FakeProc(true);
      procs.push(proc);
      return proc;
    },
    transcribe: async () => {
      const next = transcripts.shift();
      if (next instanceof Error) throw next;
      return next ?? "";
    },
    speechModel: {
      warm: () => void warmed.n++,
      ready: () => speechReady,
      download: () =>
        new Promise<void>((resolve, reject) => {
          download.calls++;
          download.resolve = () => {
            speechReady = true;
            resolve();
          };
          download.reject = reject;
        }),
    },
    brain,
    openFile: async (): Promise<OpenResult> => ({ status: "none" }),
    open: async (what, pick): Promise<OpenResult> => {
      if (what === "note" && pick === undefined) return { status: "unsure", choices: ["Notepad", "Notepad++"] };
      opened.push(pick === undefined ? what : `${what}#${pick}`);
      return { status: "launched", count: 1, inBrowser: false };
    },
    pointerCommand: options.head ? (command) => (pointerCommands.push(command), true) : undefined,
    cancelPointerCue: options.head ? () => void cancelledCue++ : undefined,
    showHelp: () => void helped++,
    barVisible: options.barVisible ?? (() => false),
    onChange: (on) => void changes.push(on),
    notify: (text) => void notices.push(text),
    wakeWord: options.wakeWord ?? null,
  };
  const controller = new VoiceController(deps);

  /** Turns on and lets every page and the helper come up. */
  async function start(): Promise<void> {
    controller.toggle();
    for (const o of overlays) o.emit("control:ready", {});
    await settle();
  }

  /** The user says `text`: audio goes to the audio page, the fake recogniser answers with `text`. */
  async function say(text: string): Promise<void> {
    transcripts.push(text);
    const audio = [silence(LEAD_SILENCE_MS), burst(SPEECH_MS), silence(TRAIL_SILENCE_MS)];
    for (const part of audio) {
      const batch = samplesFor(BATCH_MS);
      for (let at = 0; at < part.length; at += batch) {
        overlays[0]!.emit("control:audio", part.slice(at, at + batch));
        timers.advance(BATCH_MS);
      }
    }
    await settle();
  }

  const logged = () => JSON.stringify(events);
  const written = () => procs.flatMap((p) => p.written);
  return { controller, timers, events, overlays, procs, transcripts, changes, notices, opened, brainCalls, download, warmed, pointerCommands, logged, written, start, say, cancelledCue: () => cancelledCue, helped: () => helped };
}

describe("turning on and off", () => {
  it("opens the audio page on screen 1 and a draw page on each other screen, then shows each screen's number for 2 s", async () => {
    const r = rig();
    await r.start();
    expect(r.controller.on).toBe(true);
    expect(r.changes).toEqual([true]);
    expect(r.overlays.map((o) => [o.screen.number, o.role])).toEqual([[1, "audio"], [2, "draw"]]);
    expect(r.overlays[0]!.inits()).toEqual([{ mic: true }]);
    expect(r.overlays[1]!.inits()).toEqual([{ mic: false }]);
    expect(r.overlays[0]!.draws().at(-1)).toMatchObject({ banner: "1", pill: { text: "Listening · say help", tone: "idle" } });
    expect(r.overlays[1]!.draws().at(-1)).toMatchObject({ banner: "2", pill: null });
    r.timers.advance(2000);
    expect(r.overlays[0]!.draws().at(-1)!.banner).toBeNull();
    expect(r.overlays[1]!.draws().at(-1)!.banner).toBeNull();
    expect(r.events.map((e) => e.event)).toContain("control_on");
  });

  it("turning it off stops everything: overlays (the microphone), helper, listener, and unloads the AI", async () => {
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" } } });
    await r.start();
    expect(r.brainCalls.warm).toBe(1);
    r.controller.toggle();
    expect(r.controller.on).toBe(false);
    expect(r.changes).toEqual([true, false]);
    expect(r.overlays.every((o) => o.closed)).toBe(true);
    expect(r.procs[0]!.killed).toBe(true);
    await settle();
    expect(r.brainCalls.unload).toBe(1);
    expect(r.events).toContainEqual({ level: "info", event: "control_off", data: { reason: "toggle" } });
    // Audio that arrives afterwards is ignored.
    r.overlays[0]!.emit("control:audio", burst(100));
    expect(r.transcripts).toEqual([]);
  });

  it("does not start the AI when it is switched off or the model is missing, and never unloads one it never loaded", async () => {
    const r = rig({ brain: { status: { ok: false, reason: "model_missing" } } });
    await r.start();
    expect(r.brainCalls.warm).toBe(0);
    r.controller.toggle();
    await settle();
    expect(r.brainCalls.unload).toBe(0);
    expect(r.events).toContainEqual({ level: "info", event: "control_brain", data: { ok: false, reason: "model_missing" } });
  });

  it("turns off on lock, on a display change, and on quit, each with its reason", async () => {
    for (const [act, reason] of [
      [(c: VoiceController) => c.locked(), "locked"],
      [(c: VoiceController) => c.stop(), "quit"],
    ] as const) {
      const r = rig();
      await r.start();
      act(r.controller);
      expect(r.controller.on).toBe(false);
      expect(r.events).toContainEqual({ level: "info", event: "control_off", data: { reason } });
    }
    const r = rig();
    await r.start();
    r.controller.displaysChanged();
    expect(r.controller.on).toBe(true);
    const changed = rig();
    await changed.start();
    // A different set of screens than the one the session started with.
    (changed.controller as unknown as { deps: VoiceControllerDeps }).deps.screens = () => ONE_SCREEN;
    changed.controller.displaysChanged();
    expect(changed.controller.on).toBe(false);
    expect(changed.events).toContainEqual({ level: "info", event: "control_off", data: { reason: "displays" } });
  });

  it("turns off after the idle time without an understood command, but a command restarts the clock", async () => {
    const r = rig();
    await r.start();
    r.timers.advance(IDLE_MS - 5000);
    await r.say("press enter");
    r.timers.advance(IDLE_MS - 5000);
    expect(r.controller.on).toBe(true);
    r.timers.advance(10_000);
    expect(r.controller.on).toBe(false);
    expect(r.events).toContainEqual({ level: "info", event: "control_off", data: { reason: "idle" } });
  });

  it("turns off with a notice when a page fails, the helper dies or the microphone fails", async () => {
    const page = rig();
    await page.start();
    page.overlays[1]!.onFailed("render process gone");
    expect(page.controller.on).toBe(false);
    expect(page.notices).toEqual(["The voice control overlay stopped."]);

    const helper = rig();
    await helper.start();
    helper.procs[0]!.exit(1);
    expect(helper.controller.on).toBe(false);
    expect(helper.notices).toEqual(["The control helper stopped."]);

    const mic = rig();
    await mic.start();
    mic.overlays[0]!.emit("control:error", { stage: "mic", error: "Permission denied" });
    expect(mic.controller.on).toBe(false);
    expect(mic.notices).toEqual(["Couldn't start the microphone."]);
  });
});

describe("the speech model", () => {
  it("starts loading as the microphone opens, so the first command does not wait for it", async () => {
    const r = rig();
    await r.start();
    expect(r.warmed.n).toBe(1);
    const missing = rig({ speechReady: false });
    await missing.start();
    expect(missing.warmed.n).toBe(0); // nothing to load until the download is in
    missing.download.resolve();
    await settle();
    expect(missing.warmed.n).toBe(1);
  });

  it("downloads a missing one first, with the pill saying so, and opens the microphone only when it is in", async () => {
    const r = rig({ speechReady: false });
    await r.start();
    expect(r.download.calls).toBe(1);
    // The size comes from the pinned model, so it cannot go stale when the model changes (Parakeet: 661 MB).
    expect(r.overlays[0]!.pill()).toBe("Downloading the speech model (661 MB)…");
    expect(r.overlays[0]!.inits()).toEqual([{ mic: false }]);
    r.timers.advance(IDLE_MS + 1000); // downloading is not idle
    expect(r.controller.on).toBe(true);
    r.download.resolve();
    await settle();
    expect(r.overlays[0]!.inits().at(-1)).toEqual({ mic: true });
    expect(r.overlays[0]!.pill()).toBe("Listening · say help");
  });

  it("a failed download turns the mode off and says why", async () => {
    const r = rig({ speechReady: false });
    await r.start();
    r.download.reject(new Error("network down"));
    await settle();
    expect(r.controller.on).toBe(false);
    expect(r.notices).toEqual(["Couldn't download the speech model. Check the internet connection, then try again."]);
  });
});

describe("what is said", () => {
  it("runs a grammar command through the helper, and shows what was heard", async () => {
    const r = rig();
    await r.start();
    await r.say("Press enter.");
    expect(r.written().some((l) => /^\d+ keys enter 100$/.test(l))).toBe(true);
    expect(r.overlays[0]!.draws().some((d) => d.pill?.text === "“Press enter.”")).toBe(true);
    expect(r.overlays[0]!.pill()).toBe("Done");
  });

  it("opens an app through the launcher dependency", async () => {
    const r = rig();
    await r.start();
    await r.say("open chrome");
    expect(r.opened).toEqual(["chrome"]);
  });

  it("reads 'left screen' from where the screens are: here screen 2 is the left one", async () => {
    const r = rig();
    await r.start();
    await r.say("move this to the left screen");
    // Screen 2's work area, not screen 1's (the main display, which is on the right).
    expect(r.written().some((l) => /^\d+ movewin 100 -1920 3 1920 1040$/.test(l))).toBe(true);
    expect(r.written().some((l) => /^\d+ movewin 100 0 0 /.test(l))).toBe(false);
  });

  it("'the other screen' is the one the front window is not on", async () => {
    const r = rig();
    await r.start();
    await r.say("move this to the other screen");
    await settle();
    // The front window is on screen 1, so it goes to screen 2.
    expect(r.written().some((l) => /^\d+ movewin 100 -1920 3 1920 1040$/.test(l))).toBe(true);
    expect(r.overlays[0]!.pill()).toBe("Done");
    expect(r.events).toContainEqual({ level: "info", event: "control_understood", data: { via: "grammar", steps: 1 } });
  });

  it("'the other screen' at the end of an open is a screen, not part of the app's name", async () => {
    const r = rig();
    await r.start();
    await r.say("open spotify on the other screen");
    await settle();
    expect(r.opened).toEqual(["spotify"]);
    expect(r.events).toContainEqual({ level: "info", event: "control_understood", data: { via: "grammar", steps: 1 } });
  });

  it("an unsure open reads out the choices, and a bare number said next opens that one", async () => {
    const r = rig();
    await r.start();
    await r.say("open note");
    await settle();
    expect(r.overlays[0]!.pill()).toBe("Which one? 1 Notepad, 2 Notepad++. Say a number");
    await r.say("two");
    await settle();
    expect(r.opened).toEqual(["note#1"]);
  });

  it("'the other screen' with one screen is not a command", async () => {
    const r = rig({ screens: ONE_SCREEN });
    await r.start();
    await r.say("move this to the other screen");
    await settle();
    expect(r.written().some((l) => / movewin /.test(l))).toBe(false);
    expect(r.overlays[0]!.pill()).toBe("I didn't understand that");
  });

  it("gives head mode's pointer phrases to the head pointer", async () => {
    const r = rig({ head: true });
    await r.start();
    await r.say("click it");
    expect(r.pointerCommands).toEqual(["click"]);
  });

  it("'stop listening' turns the mode off; 'stop' with nothing running just says so", async () => {
    const r = rig();
    await r.start();
    await r.say("stop");
    expect(r.controller.on).toBe(true);
    expect(r.overlays[0]!.pill()).toBe("Stopped");
    await r.say("stop listening");
    expect(r.controller.on).toBe(false);
    expect(r.events).toContainEqual({ level: "info", event: "control_off", data: { reason: "voice" } });
  });

  it("a spoken 'stop' also drops a head-pointer click that is waiting", async () => {
    const r = rig({ head: true });
    await r.start();
    await r.say("cancel");
    expect(r.cancelledCue()).toBe(1);
  });

  it("'confirm' with nothing waiting is not a command; 'yes' alone is not understood", async () => {
    const r = rig();
    await r.start();
    await r.say("confirm");
    await r.say("yes");
    expect(r.written().filter((l) => / (click|keys|type) /.test(l))).toEqual([]);
  });

  it("ignores everything while the launcher bar shows", async () => {
    let bar = true;
    const r = rig({ barVisible: () => bar });
    await r.start();
    await r.say("press enter");
    expect(r.written().filter((l) => / keys /.test(l))).toEqual([]);
    expect(r.events).toContainEqual({ level: "info", event: "control_ignored", data: { reason: "bar" } });
    bar = false;
    await r.say("press enter");
    expect(r.written().some((l) => / keys enter /.test(l))).toBe(true);
  });

  it("with a wake word, only phrases that start with it are commands, and the word is removed", async () => {
    const r = rig({ wakeWord: "jarvis" });
    await r.start();
    await r.say("press enter");
    expect(r.written().filter((l) => / keys /.test(l))).toEqual([]);
    await r.say("Jarvis, press tab");
    expect(r.written().some((l) => / keys tab /.test(l))).toBe(true);
    // "stop listening" without the wake word does not turn it off while nothing is running.
    await r.say("stop listening");
    expect(r.controller.on).toBe(true);
  });

  it("never logs what was said, a window title or a typed text", async () => {
    const r = rig();
    await r.start();
    await r.say("type my secret passphrase zebra");
    await r.say("click the zebra button");
    await r.say("open zebra browser");
    const logged = r.logged();
    for (const word of ["zebra", "secret", "passphrase", "Untitled", "notepad"]) expect(logged).not.toContain(word);
  });
});

describe("the AI planner", () => {
  const PHRASE = "get rid of this window for me";

  it("a phrase the grammar can't parse goes to the AI; its plan is shown, then run", async () => {
    expect(parseCommand(PHRASE, { screens: 2, head: false, numbersShown: false, awaitingConfirm: false })).toBeNull();
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [{ op: "window", action: "close" }] } } });
    await r.start();
    await r.say(PHRASE);
    expect(r.brainCalls.ask).toEqual([`Request: ${PHRASE}`]);
    expect(r.written().filter((l) => / winop /.test(l))).toEqual([]);
    r.timers.advance(PLAN_PREVIEW_MS + 50);
    await settle();
    expect(r.written().some((l) => / winop 100 close$/.test(l))).toBe(true);
    expect(r.events).toContainEqual({ level: "info", event: "control_understood", data: { via: "ai", steps: 1, ms: expect.any(Number) } });
  });

  it("without the AI (off, or not ready) the phrase is 'I didn't understand that'", async () => {
    for (const brain of ["off", { status: { ok: false, reason: "unreachable" } }] as const) {
      const r = rig({ brain });
      await r.start();
      await r.say(PHRASE);
      expect(r.overlays[0]!.pill()).toBe("I didn't understand that");
    }
  });

  it("an empty plan from the AI is 'I didn't understand that' and nothing runs", async () => {
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [] } } });
    await r.start();
    await r.say(PHRASE);
    expect(r.overlays[0]!.pill()).toBe("I didn't understand that");
    expect(r.written().filter((l) => / winop /.test(l))).toEqual([]);
  });

  it("a plan that comes back after 'stop' is dropped", async () => {
    let release: (v: unknown) => void = () => {};
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: null } });
    // Replace the AI's answer with one that waits.
    const brain = (r.controller as unknown as { deps: VoiceControllerDeps }).deps.brain!;
    brain.ask = () => new Promise((resolve) => (release = resolve));
    await r.start();
    await r.say(PHRASE);
    await r.say("stop");
    release({ steps: [{ op: "window", action: "close" }] });
    await settle();
    r.timers.advance(PLAN_PREVIEW_MS + 50);
    await settle();
    expect(r.written().filter((l) => / winop /.test(l))).toEqual([]);
  });

  it("idle does not turn the mode off while the AI is working", async () => {
    let release: (v: unknown) => void = () => {};
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: null } });
    const brain = (r.controller as unknown as { deps: VoiceControllerDeps }).deps.brain!;
    brain.ask = () => new Promise((resolve) => (release = resolve));
    await r.start();
    r.timers.advance(IDLE_MS - 5000);
    await r.say(PHRASE);
    r.timers.advance(IDLE_MS);
    expect(r.controller.on).toBe(true);
    release({ steps: [] });
    await settle();
  });

  it("a plan made stale by a later grammar command still ends the AI's turn, so idle turns the mode off", async () => {
    let release: (v: unknown) => void = () => {};
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: null } });
    const brain = (r.controller as unknown as { deps: VoiceControllerDeps }).deps.brain!;
    brain.ask = () => new Promise((resolve) => (release = resolve));
    await r.start();
    await r.say(PHRASE); // A: goes to the AI
    await r.say("help"); // B: a grammar command while A is still thinking
    release({ steps: [{ op: "window", action: "close" }] }); // A comes back, stale
    await settle();
    r.timers.advance(PLAN_PREVIEW_MS + 50);
    await settle();
    expect(r.written().filter((l) => / winop /.test(l))).toEqual([]);
    r.timers.advance(IDLE_MS + 2000);
    expect(r.controller.on).toBe(false);
    expect(r.events).toContainEqual({ level: "info", event: "control_off", data: { reason: "idle" } });
  });

  it("a bare 'stop' cancels a phrase that is still asking which screen is 'the other one'", async () => {
    const r = rig({ wakeWord: "jev" });
    await r.start();
    // The helper is slow to say which window is in front: hold its answer.
    const proc = r.procs[0]!;
    const write = proc.write.bind(proc);
    let release: () => void = () => {};
    proc.write = (line) => {
      if (line.split(" ")[1] === "wins") release = () => write(line);
      else write(line);
    };
    await r.say("jev move this to the other screen");
    await r.say("stop");
    expect(r.events).not.toContainEqual({ level: "info", event: "control_ignored", data: { reason: "wake" } });
    expect(r.overlays[0]!.pill()).toBe("Stopped");
    release();
    await settle();
    expect(r.written().some((l) => / movewin /.test(l))).toBe(false);
  });

  it("a phrase ignored for lacking the wake word neither drops the plan nor strands the AI's turn", async () => {
    let release: (v: unknown) => void = () => {};
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: null }, wakeWord: "jev" });
    const brain = (r.controller as unknown as { deps: VoiceControllerDeps }).deps.brain!;
    brain.ask = () => new Promise((resolve) => (release = resolve));
    await r.start();
    await r.say(`jev ${PHRASE}`);
    await r.say("something on the television");
    release({ steps: [] });
    await settle();
    r.timers.advance(IDLE_MS + 2000);
    expect(r.controller.on).toBe(false);
  });
});

describe("drawing", () => {
  it("puts the pill only on screen 1, and a cue or badges only on the screen they are on, in the page's own px", async () => {
    const r = rig();
    await r.start();
    const executor = (r.controller as unknown as { session: { executor: { ports: { ui: { cue(rect: unknown, ms: number): void; badges(items: unknown): void } } } } }).session.executor;
    const ui = executor.ports.ui;
    // A rect on screen 2 (x from -1920 to 0).
    ui.cue({ x: -1000, y: 103, w: 40, h: 20 }, 600);
    ui.badges([{ n: 1, rect: { x: -1000, y: 103, w: 40, h: 20 } }, { n: 2, rect: { x: 100, y: 100, w: 40, h: 20 } }]);
    const one = r.overlays[0]!.draws().at(-1)!;
    const two = r.overlays[1]!.draws().at(-1)!;
    expect(one.cue).toBeNull();
    expect(one.badges.map((b) => b.n)).toEqual([2]);
    expect(two.pill).toBeNull();
    expect(two.cue).toMatchObject({ rect: { x: 920, y: 100, w: 40, h: 20 }, ms: 600 });
    expect(two.badges).toEqual([{ n: 1, rect: { x: 920, y: 100, w: 40, h: 20 } }]);
  });

  it("does not resend a picture that has not changed", async () => {
    const r = rig();
    await r.start();
    r.timers.advance(2000); // the banners go
    const before = r.overlays[0]!.draws().length;
    r.timers.advance(3000);
    expect(r.overlays[0]!.draws().length).toBe(before);
  });

  it("keeps the pill within the page's limit even for a long phrase", async () => {
    const r = rig();
    await r.start();
    await r.say(`type ${"word ".repeat(80)}`);
    for (const d of r.overlays[0]!.draws()) expect((d.pill?.text.length ?? 0) <= 200).toBe(true);
  });
});

describe("a bad page message", () => {
  it("is dropped and logged without text", async () => {
    const r = rig();
    await r.start();
    r.overlays[0]!.emit("control:audio", "not audio");
    r.overlays[0]!.emit("control:error", { stage: "camera", error: "x" });
    expect(r.controller.on).toBe(true);
    expect(r.events.filter((e) => e.event === "control_message_invalid")).toHaveLength(2);
  });
});
