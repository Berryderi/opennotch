import { describe, expect, it } from "vitest";
import type { BrainStatus } from "../src/core/control/brain";
import { parseCommand } from "../src/core/control/grammar";
import type { ControlHelper, HelperProcess, UiElement } from "../src/core/control/helper";
import { agentActTools } from "../src/control/agentActTools";
import type { ControlDrawPayload, ControlMainToPage, ControlPageToMain } from "../src/core/control/pageProtocol";
import { numberScreens, type ScreenInfo } from "../src/core/control/screens";
import { CUE_MS, PLAN_PREVIEW_MS, type Executor, type OpenResult } from "../src/core/control/executor";
import { SAMPLE_RATE } from "../src/core/voice";
import type { Logger } from "../src/core/log";
import { appSlots, readSlot, type AgentSlots, type RunnerSlots } from "../src/control/agentRunner";
import { readingMs } from "../src/core/agent/describe";
import { FOLLOW_UP_MS } from "../src/core/agent/followUp";
import type { BrainTurn, ToolBrain } from "../src/core/agent/loop";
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

/** A helper process that answers like a desktop with one front window and, unless given some, no elements. */
class FakeProc implements HelperProcess {
  written: string[] = [];
  killed = false;
  private lineCallback: (line: string) => void = () => {};
  private exitCallbacks: ((code: number | null) => void)[] = [];
  constructor(
    private readonly foreground: boolean,
    private readonly elements: UiElement[] = [],
  ) {
    queueMicrotask(() => this.lineCallback('{"ready":true}'));
  }
  write(line: string): void {
    this.written.push(line);
    const [id, cmd, ...rest] = line.split(" ");
    const reply = (body: string): void => queueMicrotask(() => this.lineCallback(`{"id":${id},"ok":true${body}}`));
    if (cmd === "wins") reply(`,"windows":[${JSON.stringify({ ...WINDOW, foreground: this.foreground })}]`);
    else if (cmd === "scan") reply(`,"window":${JSON.stringify(WINDOW)},"elements":${JSON.stringify(this.elements)},"truncated":false,"ms":1`);
    else if (cmd === "hit") {
      // The names of the elements at the point, inside the one window.
      const [x, y] = rest.map(Number) as [number, number];
      const names = this.elements.filter((e) => x >= e.rect.x && x < e.rect.x + e.rect.w && y >= e.rect.y && y < e.rect.y + e.rect.h).map((e) => e.name);
      reply(`,"hwnd":${WINDOW_HWND},"names":${JSON.stringify(names)},"cut":false`);
    }
    else if (cmd === "focused") reply(',"name":"OK","cut":false,"editable":false,"page":false');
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
  /**
   * The PC agent (the config setting on): its model plays these turns, one per call; the last repeats. `slots`: fixed
   * runners, or a function that builds them from the session's own helper and executor (as main.ts does).
   */
  agent?: { turns: (BrainTurn | Promise<BrainTurn>)[]; slots?: RunnerSlots | ((helper: ControlHelper, executor: Executor) => AgentSlots) };
  /** What the fake helper's scan finds in the front window (and its hit test reports at a point). */
  scan?: UiElement[];
  /** Claude takes every command first (a key saved, under the daily cap, reachable). */
  agentFirst?: () => boolean;
}

const DELETE_ASK = /^Click “Delete account” in .+\. Say confirm to click it, or stop$/;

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

  const agentCalls = { next: 0, said: [] as string[], ran: [] as string[] };
  const agentBrain: ToolBrain = {
    next: async ({ messages }) => {
      const user = messages.find((m) => m.role === "user") as { content: string } | undefined;
      if (agentCalls.next === 0 && user) agentCalls.said.push(user.content);
      const turns = options.agent!.turns;
      return turns[Math.min(agentCalls.next++, turns.length - 1)]!;
    },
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
      const proc = new FakeProc(true, options.scan);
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
    ...(options.agentFirst ? { agentFirst: options.agentFirst } : {}),
    ...(options.agent
      ? {
          agent: {
            brain: agentBrain,
            readAsks: () => false,
            slots: (helper, executor) => {
              const given = options.agent!.slots;
              if (typeof given === "function") return given(helper, executor);
              return (
                given ?? {
                  read: readSlot(async (name) => {
                    agentCalls.ran.push(name);
                    return { ok: true, text: "C: 120 GB free of 476 GB" };
                  }),
                }
              );
            },
          },
        }
      : {}),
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
  return { agentCalls, controller, timers, events, overlays, procs, transcripts, changes, notices, opened, brainCalls, download, warmed, pointerCommands, logged, written, start, say, cancelledCue: () => cancelledCue, helped: () => helped };
}

const AUDIO = new Float32Array(SAMPLE_RATE);
/** Starts inject() and moves the fake clock until it answers (or `maxMs` pass). `pagesLoad`: the new overlay pages come up, as r.start() does. */
async function inject(r: ReturnType<typeof rig>, text: string | Error, maxMs = 30_000, pagesLoad = false) {
  r.transcripts.push(text);
  let result: Awaited<ReturnType<VoiceController["inject"]>> | undefined;
  const before = r.overlays.length;
  const done = r.controller.inject(AUDIO).then((x) => (result = x));
  if (pagesLoad) for (const o of r.overlays.slice(before)) o.emit("control:ready", {});
  await settle();
  for (let waited = 0; result === undefined && waited < maxMs; waited += BATCH_MS) {
    r.timers.advance(BATCH_MS);
    await settle();
  }
  await done;
  return result!;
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

  it("with the AI switched off the phrase is 'I didn't understand that'", async () => {
    const r = rig({ brain: "off" });
    await r.start();
    await r.say(PHRASE);
    expect(r.overlays[0]!.pill()).toBe("I didn't understand that");
  });

  it.each([
    ["unreachable", "Only simple commands work: the PC's AI isn't running. Start Ollama, or add a Claude key."],
    ["model_missing", "Only simple commands work: Ollama lacks the model. On the PC: ollama pull qwen3:8b"],
  ] as const)("with no AI to ask (%s) the phrase says what to do", async (reason, told) => {
    const r = rig({ brain: { status: { ok: false, reason } } });
    await r.start();
    await r.say(PHRASE);
    expect(r.overlays[0]!.pill()).toBe(told);
  });

  it("starting Ollama is enough: the next phrase looks again, once, and reaches the AI", async () => {
    const r = rig({ brain: { status: { ok: false, reason: "unreachable" }, answer: { steps: [] } } });
    const brain = (r.controller as unknown as { deps: VoiceControllerDeps }).deps.brain!;
    let looks = 0;
    let up = false;
    brain.status = async () => (looks++, up ? { ok: true, model: "qwen3:8b" } : { ok: false, reason: "unreachable" });
    await r.start();
    await r.say(PHRASE);
    expect(looks).toBe(1);
    expect(r.brainCalls.ask).toEqual([]);
    up = true;
    await r.say(PHRASE);
    await settle();
    expect(looks).toBe(2);
    expect(r.brainCalls.ask).toEqual([`Request: ${PHRASE}`]);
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

describe("the PC agent (setting on)", () => {
  const QUESTION = "how much space is left on my c drive";
  const LONG_ANSWER = "Drive C has 120 GB free of 476 GB, drive D has 800 GB free of 931 GB, and the USB stick E has 3 GB free of 16 GB, so there is plenty of room on all three of them right now.";
  const refuses = { status: { ok: true, model: "qwen3:8b" } as BrainStatus, answer: { steps: [] } };
  const answer = (text: string): BrainTurn => ({ call: { name: "answer", args: { text } } });
  const SYSINFO: BrainTurn = { call: { name: "system_info", args: { topic: "disk" } } };
  const DELETE: BrainTurn = { call: { name: "delete_to_recycle_bin", args: { path: "C:\\Users\\a\\Downloads\\setup.exe" } } };
  const CONFIRM_TEXT = "Delete to the Recycle Bin: C:\\Users\\a\\Downloads\\setup.exe. Say confirm, or no";
  const pills = (r: ReturnType<typeof rig>) => r.overlays[0]!.draws().map((d) => d.pill?.text);
  function hold() {
    let release: (t: BrainTurn) => void = () => {};
    const promise = new Promise<BrainTurn>((resolve) => (release = resolve));
    return { promise, release: (t: BrainTurn) => release(t) };
  }
  function deleting() {
    const ran: string[] = [];
    const slots: RunnerSlots = { permanent: { tools: ["delete_to_recycle_bin"], run: async (name) => (ran.push(name), { ok: true, text: "moved" }) } };
    return { ran, slots };
  }

  it("a phrase the planner refuses goes to the agent, with the PC's windows; each stage shows, then the answer, long, for its reading time", async () => {
    const r = rig({ brain: refuses, agent: { turns: [SYSINFO, answer(LONG_ANSWER)] } });
    await r.start();
    await r.say(QUESTION);
    await settle();
    expect(r.brainCalls.ask).toEqual([`Request: ${QUESTION}`]);
    expect(r.agentCalls.said[0]).toContain(`Request: ${QUESTION}`);
    expect(r.agentCalls.said[0]).toContain('- "Untitled" (notepad, screen 1, in front)');
    expect(r.agentCalls.ran).toEqual(["system_info"]);
    expect(pills(r)).toEqual(expect.arrayContaining(["Working it out…", "Thinking…", "Checking the PC…"]));
    expect(r.overlays[0]!.draws().at(-1)!.pill).toEqual({ text: LONG_ANSWER, tone: "ok", long: true });
    const ms = readingMs(LONG_ANSWER);
    expect(ms).toBeGreaterThan(5000);
    r.timers.advance(ms - 1000);
    expect(r.overlays[0]!.pill()).toBe(LONG_ANSWER);
    r.timers.advance(2000);
    expect(r.overlays[0]!.pill()).toBe("Listening · say help");
    expect(r.events).toContainEqual({ level: "info", event: "control_understood", data: { via: "agent" } });
  });

  it("'say that again' shows the last answer again, for its reading time, without asking the AI (item 6, 2026-11-25)", async () => {
    const r = rig({ brain: refuses, agent: { turns: [SYSINFO, answer(LONG_ANSWER)] } });
    await r.start();
    await r.say(QUESTION);
    await settle();
    r.timers.advance(readingMs(LONG_ANSWER) + 1000);
    expect(r.overlays[0]!.pill()).toBe("Listening · say help");
    const asked = r.brainCalls.ask.length;
    const turns = r.agentCalls.next;
    await r.say("can you say that again");
    await settle();
    expect(r.overlays[0]!.draws().at(-1)!.pill).toEqual({ text: LONG_ANSWER, tone: "ok", long: true });
    expect(r.brainCalls.ask.length).toBe(asked);
    expect(r.agentCalls.next).toBe(turns);
    r.timers.advance(readingMs(LONG_ANSWER) - 1000);
    expect(r.overlays[0]!.pill()).toBe(LONG_ANSWER);
  });

  it("'repeat that' with no answer yet says there is nothing to repeat", async () => {
    const r = rig({ brain: refuses, agent: { turns: [answer("x")] } });
    await r.start();
    await r.say("repeat that");
    await settle();
    expect(r.overlays[0]!.pill()).toBe("Nothing to repeat yet");
    expect(r.brainCalls.ask).toEqual([]);
  });

  it("a question the agent asks stays on screen as 'Jev asked: ...', and the next phrase goes to the agent, not the planner (issue #27)", async () => {
    const ASK = "Which one? 1 Folder: projects, 2 Sample Desktop Apps";
    const r = rig({ brain: refuses, agent: { turns: [answer(ASK), answer("Done.")] } });
    await r.start();
    await r.say("get my project up for me");
    await settle();
    expect(r.brainCalls.ask).toHaveLength(1);
    expect(r.overlays[0]!.pill()).toBe(`Jev asked: ${ASK}`);
    r.timers.advance(readingMs(`Jev asked: ${ASK}`) + 1000);
    expect(r.overlays[0]!.pill()).toBe(`Jev asked: ${ASK}`); // still waiting for the answer
    await r.say("the second one");
    await settle();
    expect(r.brainCalls.ask).toHaveLength(1); // the planner never saw "the second one"
    expect(r.agentCalls.next).toBe(2);
    expect(r.events).toContainEqual({ level: "info", event: "voice_agent_follow_up", data: { steps: 0 } });
  });

  // #29 x #27: a tapped choice on the agent's follow-up card answers like saying "the second one" (a bare "2" would be
  // the executor's number grammar), and only while that question is still the one open.
  it("a tapped choice on the agent's 'Jev asked: ...' card goes to the agent as 'the second one'; a stale one does nothing", async () => {
    const ASK = "Which one? 1 Folder: projects, 2 Sample Desktop Apps";
    const r = rig({ brain: refuses, agent: { turns: [answer(ASK), answer("Done.")] } });
    await r.start();
    await r.say("get my project up for me");
    await settle();
    const stale = await r.controller.injectText("2", "Which one? 1 Old, 2 Older");
    expect(stale.ok).toBe(false);
    expect(stale.replies).toEqual([`Jev asked: ${ASK}`]);
    expect(r.agentCalls.next).toBe(1);
    let result: Awaited<ReturnType<VoiceController["injectText"]>> | undefined;
    const done = r.controller.injectText("2", `Jev asked: ${ASK}`).then((x) => (result = x));
    await settle();
    for (let waited = 0; result === undefined && waited < 30_000; waited += BATCH_MS) {
      r.timers.advance(BATCH_MS);
      await settle();
    }
    await done;
    expect(result!.heard).toBe("the second one");
    expect(r.brainCalls.ask).toHaveLength(1); // the planner never saw it
    expect(r.agentCalls.next).toBe(2);
    expect(r.events).toContainEqual({ level: "info", event: "voice_agent_follow_up", data: { steps: 0 } });
  });

  it("after a look at the screen, a tap on the choices card still answers it, and the note comes with the answer", async () => {
    const ASK = "Which one? 1 Calendar, 2 Mail. Say a number";
    const look: BrainTurn = { call: { name: "look_at_screen", args: {} } };
    const slots: RunnerSlots = { read: { tools: ["look_at_screen"], run: async () => ({ ok: true, text: "a picture", image: { mediaType: "image/jpeg", base64: "x" } }) } };
    const r = rig({ brain: refuses, agent: { turns: [look, answer(ASK), answer("It is the calendar.")], slots } });
    await r.start();
    await r.say("what is on my screen");
    await settle();
    let result: Awaited<ReturnType<VoiceController["injectText"]>> | undefined;
    const done = r.controller.injectText("1", `Jev asked: ${ASK}`).then((x) => (result = x));
    await settle();
    for (let waited = 0; result === undefined && waited < 30_000; waited += BATCH_MS) {
      r.timers.advance(BATCH_MS);
      await settle();
    }
    await done;
    expect(result!.heard).toBe("the first one");
    expect(result!.replies).toContain("I looked at your screen. It is the calendar.");
  });

  it("a list longer than an error may be reaches the phone whole, ending included", async () => {
    const elements = Array.from({ length: 20 }, (_, i) => ({ type: "Button", name: `Quarterly report number ${i}`, rect: { x: 20 * i, y: 10, w: 10, h: 10 }, enabled: true, editable: false, password: false }));
    const r = rig({ scan: elements });
    const list = (await inject(r, "show numbers", 30_000, true)).replies.at(-1)!;
    expect(list.length).toBeGreaterThan(300);
    expect(list).toContain("20 Quarterly report number 19. Say a number");
  });

  it("\"show numbers\" from the phone gets the whole list, and a tapped number on it clicks", async () => {
    const elements = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ type: "Button", name: `Quarterly report number ${"x".repeat(i)}`, rect: { x: 20 * i, y: 10, w: 10, h: 10 }, enabled: true, editable: false, password: false }));
    const r = rig({ scan: elements });
    const shown = await inject(r, "show numbers", 30_000, true);
    const list = shown.replies.at(-1)!;
    expect(list.length).toBeGreaterThan(200);
    expect(list.startsWith("Numbers: 1 Quarterly report number x, 2 ")).toBe(true);
    expect(list.endsWith("Say a number")).toBe(true);
    expect(shown.replies).not.toContain("Done");
    let result: Awaited<ReturnType<VoiceController["injectText"]>> | undefined;
    const done = r.controller.injectText("2", list).then((x) => (result = x));
    for (let waited = 0; result === undefined && waited < 30_000; waited += BATCH_MS) {
      r.timers.advance(BATCH_MS);
      await settle();
    }
    await done;
    expect(result!.ok).toBe(true);
    expect(r.written().some((line) => / click /.test(line))).toBe(true);
  });

  it("the question goes away when its time is up: the next phrase takes the usual path", async () => {
    const ASK = "Which file did you mean?";
    const r = rig({ brain: refuses, agent: { turns: [answer(ASK)] } });
    await r.start();
    await r.say("get my project up for me");
    await settle();
    r.timers.advance(FOLLOW_UP_MS + 1000);
    expect(r.overlays[0]!.pill()).toBe("Listening · say help");
    await r.say("the second one");
    await settle();
    expect(r.brainCalls.ask).toHaveLength(2); // the planner first, as for any new phrase
    expect(r.events.some((e) => e.event === "voice_agent_follow_up")).toBe(false);
  });

  it("'never mind' while a question is waiting drops it: the next phrase takes the usual path", async () => {
    const ASK = "Which file did you mean?";
    const r = rig({ brain: refuses, agent: { turns: [answer(ASK)] } });
    await r.start();
    await r.say("get my project up for me");
    await settle();
    expect(r.overlays[0]!.pill()).toBe(`Jev asked: ${ASK}`); // the question is waiting, well inside its minute
    await r.say("never mind");
    await settle();
    expect(r.overlays[0]!.pill()).not.toBe(`Jev asked: ${ASK}`);
    await r.say("the first one");
    await settle();
    expect(r.brainCalls.ask).toHaveLength(2); // the planner saw it: it was not taken as the answer
    expect(r.events.some((e) => e.event === "voice_agent_follow_up")).toBe(false);
  });

  it("a command the grammar reads runs as always while a question waits, and drops the question (review round 1)", async () => {
    const ASK = "Which folder did you mean?";
    const r = rig({ brain: refuses, agent: { turns: [answer(ASK)] } });
    await r.start();
    await r.say("get my project up for me");
    await settle();
    const turns = r.agentCalls.next;
    await r.say("open spotify");
    await settle();
    expect(r.opened).toEqual(["spotify"]);
    expect(r.agentCalls.next).toBe(turns); // not sent to the model
    await r.say("the first one");
    await settle();
    expect(r.brainCalls.ask).toHaveLength(2); // a fresh phrase, through the planner
    expect(r.events.some((e) => e.event === "voice_agent_follow_up")).toBe(false);
  });

  it("grammar commands and plans the planner can make never reach the agent", async () => {
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [{ op: "window", action: "close" }] } }, agent: { turns: [answer("x")] } });
    await r.start();
    await r.say("help");
    expect(r.helped()).toBe(1);
    await r.say("get rid of this window for me");
    r.timers.advance(PLAN_PREVIEW_MS + 50);
    await settle();
    expect(r.written().some((l) => / winop 100 close$/.test(l))).toBe(true);
    expect(r.agentCalls.next).toBe(0);
  });

  it("with the setting off, a refused phrase is 'I didn't understand that' and no pill is ever long", async () => {
    const r = rig({ brain: refuses });
    await r.start();
    await r.say(QUESTION);
    expect(r.overlays[0]!.pill()).toBe("I didn't understand that");
    expect(r.overlays.flatMap((o) => o.draws()).every((d) => d.pill === null || !("long" in d.pill))).toBe(true);
  });

  it("a request about files skips the planner and goes straight to the agent (real-app run: the planner's click plan timed out)", async () => {
    const say = "delete the file called throwaway note from my documents";
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [{ op: "click", what: "throwaway note", button: "left" }] } }, agent: { turns: [answer("x")] } });
    await r.start();
    await r.say(say);
    await settle();
    expect(r.brainCalls.ask).toEqual([]);
    expect(r.agentCalls.said[0]).toContain(`Request: ${say}`);
    expect(r.events).toContainEqual({ level: "info", event: "control_understood", data: { via: "agent" } });
    // With the setting off, the planner still takes it.
    const off = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [] } } });
    await off.start();
    await off.say(say);
    expect(off.brainCalls.ask).toEqual([`Request: ${say}`]);
  });

  it("a close that names a window goes straight to the agent (its close_window confirms the exact window) (follow-up 6.2)", async () => {
    const say = "close the calculator window";
    const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [{ op: "window", action: "close" }] } }, agent: { turns: [answer("x")] } });
    await r.start();
    await r.say(say);
    await settle();
    expect(r.brainCalls.ask).toEqual([]);
    expect(r.agentCalls.said[0]).toContain(`Request: ${say}`);
    // "close this window" is the grammar's, as before.
    await r.say("close this window");
    expect(r.written().some((l) => / winop 100 close$/.test(l))).toBe(true);
    expect(r.agentCalls.said).toHaveLength(1);
  });

  it("opening a file by name is not diverted: the planner still gets a phrase the grammar did not read", async () => {
    const say = "could you bring my essay up please";
    const r = rig({ brain: refuses, agent: { turns: [answer("x")] } });
    await r.start();
    await r.say(say);
    await settle();
    expect(r.brainCalls.ask).toEqual([`Request: ${say}`]);
  });

  it("without the local AI ready the agent is not tried either", async () => {
    const r = rig({ brain: { status: { ok: false, reason: "unreachable" } }, agent: { turns: [answer("x")] } });
    await r.start();
    await r.say(QUESTION);
    expect(r.overlays[0]!.pill()).toContain("the PC's AI isn't running");
    expect(r.agentCalls.next).toBe(0);
  });

  it("'confirm' approves the agent's permanent call, which runs only then; the pill shows what ran", async () => {
    const d = deleting();
    const r = rig({ brain: refuses, agent: { turns: [DELETE, answer("Deleted the Spotify installer.")], slots: d.slots } });
    await r.start();
    await r.say("delete the installer in my downloads");
    await settle();
    expect(r.overlays[0]!.draws().at(-1)!.pill).toEqual({ text: CONFIRM_TEXT, tone: "warn", long: true });
    expect(d.ran).toEqual([]);
    await r.say("confirm");
    await settle();
    expect(d.ran).toEqual(["delete_to_recycle_bin"]);
    expect(r.overlays[0]!.pill()).toBe("Done: Delete to the Recycle Bin: C:\\Users\\a\\Downloads\\setup.exe");
    expect(r.events).toContainEqual({ level: "info", event: "voice_agent_confirm", data: { tool: "delete_to_recycle_bin", answer: "yes" } });
  });

  it("'yes' approves too, while the agent asks", async () => {
    const d = deleting();
    const r = rig({ brain: refuses, agent: { turns: [DELETE, answer("x")], slots: d.slots } });
    await r.start();
    await r.say("delete the installer in my downloads");
    await settle();
    await r.say("yes");
    await settle();
    expect(d.ran).toEqual(["delete_to_recycle_bin"]);
  });

  it("'no' and 'cancel' decline: nothing runs, the agent is told and finishes", async () => {
    for (const word of ["no", "cancel"]) {
      const d = deleting();
      const r = rig({ brain: refuses, agent: { turns: [DELETE, answer("I deleted it.")], slots: d.slots } });
      await r.start();
      await r.say("delete the installer in my downloads");
      await settle();
      await r.say(word);
      await settle();
      expect(d.ran, word).toEqual([]);
      expect(r.agentCalls.next, word).toBe(2);
      expect(r.overlays[0]!.pill(), word).toBe("You said no, so nothing was changed");
    }
  });

  it("a new phrase during a confirm never hides what is waiting for the yes", async () => {
    const d = deleting();
    const r = rig({ brain: refuses, agent: { turns: [DELETE, answer("x")], slots: d.slots } });
    await r.start();
    await r.say("delete the installer in my downloads");
    await settle();
    await r.say("open spotify");
    expect(r.events).toContainEqual({ level: "info", event: "control_ignored", data: { reason: "agent_busy" } });
    expect(r.overlays[0]!.pill()).toBe(CONFIRM_TEXT);
    expect(r.opened).toEqual([]);
  });

  it("'stop' during a confirm stops the agent: nothing runs and the model is not asked again", async () => {
    const d = deleting();
    const r = rig({ brain: refuses, agent: { turns: [DELETE, answer("x")], slots: d.slots } });
    await r.start();
    await r.say("delete the installer in my downloads");
    await settle();
    await r.say("stop");
    await settle();
    expect(d.ran).toEqual([]);
    expect(r.agentCalls.next).toBe(1);
    expect(r.overlays[0]!.pill()).toBe("Stopped");
  });

  it("a bare 'stop' (no wake word) stops the agent while it thinks", async () => {
    const h = hold();
    const r = rig({ brain: refuses, wakeWord: "jev", agent: { turns: [h.promise] } });
    await r.start();
    await r.say(`jev ${QUESTION}`);
    await settle();
    expect(r.overlays[0]!.pill()).toBe("Thinking…");
    await r.say("stop");
    expect(r.overlays[0]!.pill()).toBe("Stopped");
    expect(r.events).not.toContainEqual({ level: "info", event: "control_ignored", data: { reason: "wake" } });
    h.release(SYSINFO);
    await settle();
    expect(r.agentCalls.ran).toEqual([]);
  });

  it("a new phrase while the agent works is refused with 'still working', and the agent carries on", async () => {
    const h = hold();
    const r = rig({ brain: refuses, agent: { turns: [h.promise, answer("Done looking.")] } });
    await r.start();
    await r.say(QUESTION);
    await settle();
    await r.say("help");
    expect(r.helped()).toBe(0);
    expect(r.overlays[0]!.pill()).toBe("Still working on that · say stop to cancel");
    expect(r.events).toContainEqual({ level: "info", event: "control_ignored", data: { reason: "agent_busy" } });
    r.timers.advance(6000);
    expect(r.overlays[0]!.pill()).toBe("Thinking…");
    h.release(SYSINFO);
    await settle();
    expect(r.overlays[0]!.pill()).toBe("Done looking.");
  });

  it("idle does not turn the mode off while the agent works", async () => {
    const h = hold();
    const r = rig({ brain: refuses, agent: { turns: [h.promise, answer("x")] } });
    await r.start();
    r.timers.advance(IDLE_MS - 5000);
    await r.say(QUESTION);
    await settle();
    r.timers.advance(IDLE_MS);
    expect(r.controller.on).toBe(true);
    h.release(SYSINFO);
    await settle();
  });

  it("turning control off stops the agent; a late reply runs nothing", async () => {
    const h = hold();
    const r = rig({ brain: refuses, agent: { turns: [h.promise, answer("x")] } });
    await r.start();
    await r.say(QUESTION);
    await settle();
    r.controller.toggle();
    h.release(SYSINFO);
    await settle();
    expect(r.agentCalls.ran).toEqual([]);
    expect(r.events).toContainEqual({ level: "info", event: "voice_agent", data: expect.objectContaining({ outcome: "stopped", by: "off" }) });
  });

  it("never logs what was said, a window title, what a tool read or the answer", async () => {
    const r = rig({ brain: refuses, agent: { turns: [SYSINFO, answer("Your drive has 120 GB free.")] } });
    await r.start();
    await r.say(QUESTION);
    await settle();
    const logged = r.logged();
    for (const word of ["space", "Untitled", "476", "120 GB"]) expect(logged).not.toContain(word);
  });

  describe("a risky click through the real act runner on the session's own executor (main.ts' slots)", () => {
    const DELETE_ACCOUNT: UiElement = { type: "Button", name: "Delete account", rect: { x: 100, y: 200, w: 120, h: 30 }, enabled: true, editable: false, password: false };
    const CLICK: BrainTurn = { call: { name: "click", args: { target: "Delete account" } } };
    const PRESS_IT = "give the account removal button a click";
    const realSlots = (helper: ControlHelper, executor: Executor): AgentSlots =>
      appSlots({
        read: async () => ({ ok: false, reason: "not in this test" }),
        more: async () => ({ ok: false, reason: "not in this test" }),
        act: agentActTools({ executor, helper, screens: () => SCREENS, folders: () => ({ desktop: "C:\\Users\\a\\Desktop", documents: "C:\\Users\\a\\Documents", downloads: "C:\\Users\\a\\Downloads", pictures: "C:\\Users\\a\\Pictures", music: "C:\\Users\\a\\Music", videos: "C:\\Users\\a\\Videos" }), log: { info: () => {}, warn: () => {}, error: () => {} } }),
        perm: Object.assign(async () => ({ ok: false as const, reason: "not in this test" }), { windowToClose: () => {} }),
        commands: false,
      });
    const clicks = (r: ReturnType<typeof rig>) => r.written().filter((l) => / click /.test(l));
    async function asking() {
      const r = rig({ brain: refuses, scan: [DELETE_ACCOUNT], agent: { turns: [CLICK, answer("Clicked it.")], slots: realSlots } });
      await r.start();
      // Not a grammar command ("click X" would be), and the planner refuses it: the agent takes it, with click offered.
      expect(parseCommand(PRESS_IT, { screens: 2, head: false, numbersShown: false, awaitingConfirm: false })).toBeNull();
      await r.say(PRESS_IT);
      await settle();
      return r;
    }

    it("the executor asks its own confirm: nothing is clicked yet", async () => {
      const r = await asking();
      expect(r.written().some((l) => / scan 100$/.test(l))).toBe(true);
      expect(clicks(r)).toEqual([]);
      expect(r.overlays[0]!.pill()).toMatch(DELETE_ASK);
      expect(r.agentCalls.next).toBe(1);
    });

    it("'confirm' reaches the executor and the click is sent, for that window", async () => {
      const r = await asking();
      await r.say("confirm");
      r.timers.advance(CUE_MS + 50);
      await settle();
      expect(clicks(r)).toEqual([expect.stringMatching(/ click 160 215 left 100$/)]);
      await settle();
      expect(r.agentCalls.next).toBe(2);
    });

    it("'stop' ends both the executor's wait and the agent: nothing is clicked and the model is not asked again", async () => {
      const r = await asking();
      await r.say("stop");
      r.timers.advance(CUE_MS + 50);
      await settle();
      expect(clicks(r)).toEqual([]);
      expect(r.agentCalls.next).toBe(1);
      expect(r.overlays[0]!.pill()).toBe("Stopped");
      // The executor's wait is gone too: a late "confirm" has nothing to approve.
      await r.say("confirm");
      r.timers.advance(CUE_MS + 50);
      await settle();
      expect(clicks(r)).toEqual([]);
      expect(r.overlays[0]!.pill()).toBe("Nothing is waiting for a yes");
    });
  });

  describe("Claude first (a key saved, under the cap, reachable)", () => {
    const closes = { status: { ok: true, model: "qwen3:8b" } as BrainStatus, answer: { steps: [{ op: "window", action: "close" }] } };

    it("a phrase the grammar or the planner would take goes straight to the agent", async () => {
      const r = rig({ brain: closes, agent: { turns: [answer("x")] }, agentFirst: () => true });
      await r.start();
      await r.say("open spotify");
      await settle();
      await r.say("get rid of this window for me");
      await settle();
      expect(r.opened).toEqual([]);
      expect(r.brainCalls.ask).toEqual([]);
      expect(r.written().some((l) => / winop /.test(l))).toBe(false);
      expect(r.agentCalls.said[0]).toContain("Request: open spotify");
      const first = r.events.filter((e) => e.event === "control_understood" && e.data?.first === true);
      expect(first).toEqual([{ level: "info", event: "control_understood", data: { via: "agent", first: true } }, expect.anything()]);
    });

    it("'stop' and 'confirm' stay the grammar's, and 'say that again' never asks Claude", async () => {
      const r = rig({ brain: closes, agent: { turns: [answer(LONG_ANSWER)] }, agentFirst: () => true });
      await r.start();
      await r.say("stop");
      expect(r.overlays[0]!.pill()).toBe("Stopped");
      await r.say("confirm");
      expect(r.overlays[0]!.pill()).toBe("Nothing is waiting for a yes");
      expect(r.agentCalls.next).toBe(0);
      await r.say(QUESTION);
      await settle();
      r.timers.advance(readingMs(LONG_ANSWER) + 1000);
      const turns = r.agentCalls.next;
      await r.say("can you say that again");
      await settle();
      expect(r.overlays[0]!.draws().at(-1)!.pill).toEqual({ text: LONG_ANSWER, tone: "ok", long: true });
      expect(r.agentCalls.next).toBe(turns);
    });

    it("a number answering an unsure open stays local", async () => {
      let first = false;
      const r = rig({ agent: { turns: [answer("x")] }, agentFirst: () => first });
      await r.start();
      await r.say("open note");
      await settle();
      first = true;
      await r.say("two");
      await settle();
      expect(r.opened).toEqual(["note#1"]);
      expect(r.agentCalls.next).toBe(0);
    });

    it("off (no key, over the cap, or Claude unreachable): today's routing, grammar and planner first", async () => {
      const r = rig({ brain: closes, agent: { turns: [answer("x")] }, agentFirst: () => false });
      await r.start();
      await r.say("open spotify");
      await settle();
      expect(r.opened).toEqual(["spotify"]);
      expect(r.agentCalls.next).toBe(0);
    });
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

describe("typing where he says (item 2, 2026-11-25)", () => {
  const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
  const typedLines = (r: ReturnType<typeof rig>) => r.written().filter((l) => / type /.test(l));
  const aiOn = { status: { ok: true, model: "qwen3:8b" } as BrainStatus, answer: { steps: [{ op: "open", what: "notepad" }, { op: "type", text: "hello" }] } };

  it("'type hello in notepad' with Notepad open focuses it and types only 'hello'", async () => {
    const r = rig();
    await r.start();
    await r.say("type hello in notepad");
    for (let i = 0; i < 5; i++) {
      r.timers.advance(1000);
      await settle();
    }
    expect(r.written().some((l) => / focus 100$/.test(l))).toBe(true);
    expect(typedLines(r)).toHaveLength(1);
    expect(typedLines(r)[0]).toContain(` type ${b64("hello")} `);
    expect(r.events).toContainEqual({ level: "info", event: "control_understood", data: { via: "grammar", steps: 2 } });
  });

  it("no window of that name and the AI on: the AI reads the phrase (open it, then type)", async () => {
    const r = rig({ brain: aiOn });
    await r.start();
    await r.say("type hello in discord");
    await settle();
    expect(r.brainCalls.ask).toEqual(["Request: type hello in discord"]);
    expect(typedLines(r)).toEqual([]);
  });

  it("no window of that name and the AI off: the words are typed whole, as before", async () => {
    const r = rig();
    await r.start();
    await r.say("type see you in the morning");
    await settle();
    expect(typedLines(r)).toHaveLength(1);
    expect(typedLines(r)[0]).toContain(` type ${b64("see you in the morning")} `);
  });

  it("'type my name in the search box' types nothing and says to say the words", async () => {
    const r = rig({ brain: aiOn });
    await r.start();
    await r.say("type my name in the search box");
    await settle();
    expect(typedLines(r)).toEqual([]);
    expect(r.written().filter((l) => / scan /.test(l))).toEqual([]);
    expect(r.brainCalls.ask).toEqual([]);
    expect(r.overlays[0]!.pill()).toBe("I only type the words you say: say them, like “type hello”");
  });

  it("'click the search box and type cats' is two grammar steps: the click, then only 'cats'", async () => {
    const r = rig({ scan: [{ type: "Edit", name: "Search box", rect: { x: 100, y: 100, w: 300, h: 30 }, enabled: true, editable: true, password: false }] });
    await r.start();
    await r.say("click the search box and type cats");
    for (let i = 0; i < 3; i++) {
      r.timers.advance(1000);
      await settle();
    }
    // This rig's pointer never moves, so the run stops at "you moved the mouse" after the click (a rig limit; the
    // executor tests cover click-then-type).
    expect(r.written().some((l) => / click 250 115 left 100$/.test(l))).toBe(true);
    expect(r.events).toContainEqual({ level: "info", event: "control_understood", data: { via: "grammar", steps: 2 } });
  });
});

describe("announce: a note from outside a command (an agent timer that came due, more-tools item 10)", () => {
  it("shows on the pill while voice control is on, and does nothing while it is off", async () => {
    const r = rig();
    r.controller.announce("Reminder: check the oven");
    expect(r.overlays).toHaveLength(0);
    await r.start();
    r.controller.announce("Reminder: check the oven");
    expect(r.overlays[0]!.pill()).toBe("Reminder: check the oven");
  });

  it("never becomes part of a running command's reply: the phone gets it on its own", async () => {
    const r = rig({ brain: { status: { ok: true } as BrainStatus, answer: new Promise(() => {}) as never } });
    await r.start();
    r.transcripts.push("frobnicate the quux");
    let result: Awaited<ReturnType<VoiceController["inject"]>> | undefined;
    void r.controller.inject(AUDIO).then((x) => (result = x));
    await settle();
    r.controller.announce("Reminder: check the oven");
    r.controller.stopTap();
    for (let i = 0; i < 5 && result === undefined; i++) {
      r.timers.advance(BATCH_MS);
      await settle();
    }
    expect(result!.replies).not.toContain("Reminder: check the oven");
  });
});

describe("a waiting question stays (follow-up 2, item 1)", () => {
  const ai = { status: { ok: true, model: "qwen3:8b" } as BrainStatus, answer: { steps: [{ op: "window", action: "close" }] } };
  const CHOICES = "Which one? 1 Notepad, 2 Notepad++. Say a number";

  it("while 'Which one?' waits, another phrase neither reaches the AI nor hides the question; a number still answers", async () => {
    const r = rig({ brain: ai });
    await r.start();
    await r.say("open note");
    await settle();
    expect(r.overlays[0]!.pill()).toBe(CHOICES);
    await r.say("get rid of this window for me");
    await settle();
    expect(r.brainCalls.ask).toEqual([]);
    expect(r.overlays[0]!.pill()).toBe(`Say a number, or stop · ${CHOICES}`);
    expect(r.events).toContainEqual({ level: "info", event: "control_ignored", data: { reason: "awaiting_answer" } });
    await r.say("two");
    await settle();
    expect(r.opened).toEqual(["note#1"]);
  });

  it("'stop' still cancels the waiting question", async () => {
    const r = rig({ brain: ai });
    await r.start();
    await r.say("open note");
    await settle();
    await r.say("stop");
    await settle();
    expect(r.overlays[0]!.pill()).toBe("Stopped");
    await r.say("two");
    await settle();
    expect(r.opened).toEqual([]);
  });

  it("while a risky click waits for confirm, another command is not run; the pill says to confirm or say no", async () => {
    const del: UiElement = { type: "Button", name: "Delete account", rect: { x: 100, y: 200, w: 120, h: 30 }, enabled: true, editable: false, password: false };
    const r = rig({ brain: ai, scan: [del] });
    await r.start();
    await r.say("click delete account");
    await settle();
    expect(r.overlays[0]!.pill()).toMatch(DELETE_ASK);
    await r.say("open spotify");
    await settle();
    expect(r.opened).toEqual([]);
    expect(r.overlays[0]!.pill()).toMatch(/^Say confirm, or no · Click “Delete account” in .+\. Say confirm to click it, or stop$/);
    await r.say("confirm");
    for (let i = 0; i < 3; i++) {
      r.timers.advance(1000);
      await settle();
    }
    expect(r.written().some((l) => / click \d+ \d+ left 100$/.test(l))).toBe(true);
  });
});

describe("inject: a command that arrives as audio from outside (the OpenNotch bridge)", () => {
  // Live run 2026-11-30: the phone got "Done" (an earlier step's pill) while the agent waited for "confirm" on a
  // command, so the owner never saw what would run and it timed out.
  it("an agent call waiting for 'confirm' hands the phone the exact confirm question; 'confirm' then runs it", async () => {
    const ran: string[] = [];
    const slots: RunnerSlots = { permanent: { tools: ["delete_to_recycle_bin"], run: async (name) => (ran.push(name), { ok: true, text: "moved" }) } };
    const ask = "Delete to the Recycle Bin: C:\\Users\\a\\Downloads\\setup.exe. Say confirm, or no";
    const r = rig({
      brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [] } },
      agent: { turns: [{ call: { name: "delete_to_recycle_bin", args: { path: "C:\\Users\\a\\Downloads\\setup.exe" } } }, { call: { name: "answer", args: { text: "Deleted it." } } }], slots },
    });
    const asked = await inject(r, "delete the installer in my downloads", 30_000, true);
    expect(asked.replies.at(-1)).toBe(ask);
    expect(ran).toEqual([]);
    const confirmed = await inject(r, "confirm");
    expect(ran).toEqual(["delete_to_recycle_bin"]);
    expect(confirmed.ok).toBe(true);
    expect(confirmed.replies).not.toContain(ask);
  });

  // #29: the phone's Yes button sends "confirm" as text, naming the question it answers. It must do exactly what saying
  // it does, and only while that question is still the open one (review round 1: a stale card must not approve another).
  describe("injectText (a tapped answer)", () => {
    const PATH = "C:\\Users\\a\\Downloads\\setup.exe";
    const deleting = (ran: string[]) =>
      rig({
        brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [] } },
        agent: {
          turns: [{ call: { name: "delete_to_recycle_bin", args: { path: PATH } } }, { call: { name: "answer", args: { text: "Deleted it." } } }],
          slots: { permanent: { tools: ["delete_to_recycle_bin"], run: async (name) => (ran.push(name), { ok: true, text: "moved" }) } } satisfies RunnerSlots,
        },
      });
    async function tap(r: ReturnType<typeof rig>, text: string, expectText: string) {
      let result: Awaited<ReturnType<VoiceController["injectText"]>> | undefined;
      const done = r.controller.injectText(text, expectText).then((x) => (result = x));
      await settle();
      for (let waited = 0; result === undefined && waited < 30_000; waited += BATCH_MS) {
        r.timers.advance(BATCH_MS);
        await settle();
      }
      await done;
      return result!;
    }

    it("'confirm' for the open question runs it like the spoken word, without transcribing", async () => {
      const ran: string[] = [];
      const r = deleting(ran);
      const asked = await inject(r, "delete the installer in my downloads", 30_000, true);
      const question = asked.replies.at(-1)!;
      expect(question).toMatch(/Say confirm, or no$/);
      const res = await tap(r, "confirm", question);
      expect(ran).toEqual(["delete_to_recycle_bin"]);
      expect(res.heard).toBe("confirm");
      expect(res.ok).toBe(true);
      expect(r.transcripts).toEqual([]); // nothing queued was used
    });

    it("'no' for the open question declines it: nothing runs", async () => {
      const ran: string[] = [];
      const r = deleting(ran);
      const asked = await inject(r, "delete the installer in my downloads", 30_000, true);
      const res = await tap(r, "no", asked.replies.at(-1)!);
      expect(ran).toEqual([]);
      expect(res.heard).toBe("no");
    });

    it("a stale card ('Close Calculator?') can't approve the newer question: nothing runs, the phone gets the open one", async () => {
      const ran: string[] = [];
      const r = deleting(ran);
      const asked = await inject(r, "delete the installer in my downloads", 30_000, true);
      const res = await tap(r, "confirm", "Close the window of the Store app “Calculator”. Say confirm, or no");
      expect(ran).toEqual([]);
      expect(res.ok).toBe(false);
      expect(res.replies).toEqual([asked.replies.at(-1)]);
      expect(r.events.some((e) => e.event === "control_inject_stale")).toBe(true);
      // the open question still waits, and the right answer still works
      await tap(r, "confirm", asked.replies.at(-1)!);
      expect(ran).toEqual(["delete_to_recycle_bin"]);
    });

    it("no open question at all: nothing runs and the phone is told", async () => {
      const r = rig();
      const res = await tap(r, "confirm", "Close the window of the Store app “Calculator”. Say confirm, or no");
      expect(res).toEqual({ heard: "confirm", replies: ["That question isn't open any more."], ok: false });
      expect(r.controller.on).toBe(false);
    });
  });

  it("turns voice control on, runs 'open chrome' through the grammar and returns what was heard and the pill texts", async () => {
    const r = rig();
    expect(r.controller.on).toBe(false);
    const res = await inject(r, "open chrome");
    expect(r.controller.on).toBe(true);
    expect(r.opened).toEqual(["chrome"]);
    expect(res.heard).toBe("open chrome");
    expect(res.ok).toBe(true);
    expect(res.replies.length).toBeGreaterThan(0);
    expect(res.replies).not.toContain("“open chrome”"); // the echo of what was heard is `heard`, not a reply
    expect(res.replies).toEqual([expect.any(String)]);
  });

  it("returns the text shown for a command that ends on a pill ('Press enter' → 'Done')", async () => {
    const r = rig();
    const res = await inject(r, "Press enter.");
    expect(r.written().some((l) => /^\d+ keys enter 100$/.test(l))).toBe(true);
    expect(res).toEqual({ heard: "Press enter.", replies: ["Done"], ok: true });
  });

  it("is ok:false with the reason when the command is refused or not understood", async () => {
    const r = rig();
    const res = await inject(r, "type my name");
    expect(res.ok).toBe(false);
    expect(res.replies).toEqual(["I only type the words you say: say them, like “type hello”"]);
    const other = await inject(r, "frobnicate the quux");
    expect(other.ok).toBe(false);
    expect(other.replies.length).toBeGreaterThan(0);
  });

  it("works on a session that is already on, and leaves it on", async () => {
    const r = rig();
    await r.start();
    const res = await inject(r, "open chrome");
    expect(res.ok).toBe(true);
    expect(r.opened).toEqual(["chrome"]);
    expect(r.controller.on).toBe(true);
    expect(r.changes).toEqual([true]);
  });

  it("waits for the agent's answer and returns it, then ends", async () => {
    const r = rig({
      brain: { status: { ok: true } as BrainStatus, answer: { steps: [] } },
      agent: { turns: [{ call: { name: "system_info", args: { topic: "disk" } } }, { call: { name: "answer", args: { text: "C: has 120 GB free of 476 GB." } } }] },
    });
    const res = await inject(r, "how much space is left on my C drive");
    expect(res.replies.join(" ")).toContain("120 GB");
    expect(res.ok).toBe(true);
  });

  describe("an answer that takes longer than 20 s", () => {
    const slow = () => {
      let answered: (turn: BrainTurn) => void = () => {};
      const turn = new Promise<BrainTurn>((resolve) => (answered = resolve));
      const r = rig({ brain: { status: { ok: true } as BrainStatus, answer: { steps: [] } }, agent: { turns: [turn] } });
      return { r, answered };
    };
    async function pass(r: ReturnType<typeof rig>, ms: number): Promise<void> {
      for (let waited = 0; waited < ms; waited += 1_000) {
        r.timers.advance(1_000);
        await settle();
      }
    }
    const late = (res: Awaited<ReturnType<VoiceController["inject"]>>) => {
      const box: { result?: Awaited<ReturnType<VoiceController["inject"]>> } = {};
      void res.later!.then((x) => (box.result = x));
      return box;
    };

    it("comes later as that command's answer, and nothing runs beside it until then", async () => {
      const { r, answered } = slow();
      const first = await inject(r, "how much space is left on my C drive", 40_000);
      expect(first.replies.at(-1)).toBe("Still working on that.");
      const box = late(first);
      expect(await inject(r, "open chrome")).toMatchObject({ ok: false, replies: ["Another spoken command is still running."] });
      answered({ call: { name: "answer", args: { text: "120 GB free." } } });
      await pass(r, 2_000);
      expect(box.result).toMatchObject({ ok: true });
      expect(box.result!.replies.join(" ")).toContain("120 GB free.");
      expect(box.result!.replies).not.toContain("Still working on that.");
      expect((await inject(r, "open chrome")).ok).toBe(true);
    });

    it("stop ends it", async () => {
      const { r } = slow();
      const box = late(await inject(r, "how much space is left on my C drive", 40_000));
      expect(r.controller.stopTap()).toMatchObject({ stop: "stopped" });
      await pass(r, 2_000);
      expect(box.result).toMatchObject({ ok: false });
      expect(box.result!.replies).toContain("Stopped");
      expect((await inject(r, "open chrome")).ok).toBe(true);
    });

    it("is given up after five minutes, so later commands are not refused for ever", async () => {
      const { r } = slow();
      const box = late(await inject(r, "how much space is left on my C drive", 40_000));
      await pass(r, 5 * 60_000 + 2_000);
      expect(box.result).toMatchObject({ ok: false });
      expect(box.result!.replies.at(-1)).toBe("That took more than five minutes, so I stopped it.");
      expect((await inject(r, "open chrome")).ok).toBe(true);
    });

    it("that is a question ends the wait there, so it can be answered", async () => {
      let answered: (turn: BrainTurn) => void = () => {};
      const turn = new Promise<BrainTurn>((resolve) => (answered = resolve));
      const slots: RunnerSlots = { permanent: { tools: ["delete_to_recycle_bin"], run: async () => ({ ok: true, text: "moved" }) } };
      const r = rig({ brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [] } }, agent: { turns: [turn, { call: { name: "answer", args: { text: "Deleted it." } } }], slots } });
      const box = late(await inject(r, "delete the file x dot exe", 40_000));
      answered({ call: { name: "delete_to_recycle_bin", args: { path: "C:\\x.exe" } } });
      await pass(r, 2_000);
      expect(box.result!.replies.at(-1)).toContain("Say confirm, or no");
      expect((await inject(r, "confirm", 40_000)).replies).not.toContain("Another spoken command is still running.");
    });
  });

  it("stops waiting after 20 s and says it is still working", async () => {
    const r = rig({
      brain: { status: { ok: true } as BrainStatus, answer: { steps: [] } },
      agent: { turns: [new Promise<BrainTurn>(() => {})] },
    });
    const res = await inject(r, "how much space is left on my C drive", 40_000);
    expect(res.replies.at(-1)).toBe("Still working on that.");
    expect(r.timers.now - 1_000_000).toBeLessThanOrEqual(20_500);
  });

  it("answers ok:false when the words can't be read, and when there are none", async () => {
    const r = rig();
    expect(await inject(r, new Error("worker died"))).toMatchObject({ ok: false, heard: "" });
    expect(await inject(r, "  ")).toMatchObject({ ok: false, heard: "" });
  });

  it("refuses a second one while the first runs", async () => {
    const r = rig();
    r.transcripts.push("open chrome");
    const first = r.controller.inject(AUDIO);
    const second = await r.controller.inject(AUDIO);
    expect(second).toMatchObject({ ok: false, replies: ["Another spoken command is still running."] });
    let result: Awaited<typeof first> | undefined;
    void first.then((x) => (result = x));
    for (let waited = 0; result === undefined && waited < 30_000; waited += BATCH_MS) {
      r.timers.advance(BATCH_MS);
      await settle();
    }
    expect(result?.ok).toBe(true);
  });

  describe("stop from the phone while a command runs, and a run that breaks", () => {
    /** The AI never answers: the command stays in flight until something ends it. */
    const slowRig = () => rig({ brain: { status: { ok: true } as BrainStatus, answer: new Promise(() => {}) as never } });
    type R = ReturnType<typeof rig>;
    async function tick(r: R, times = 3): Promise<void> {
      for (let i = 0; i < times; i++) {
        await settle();
        r.timers.advance(BATCH_MS);
      }
      await settle();
    }
    async function startSlow(r: R) {
      r.transcripts.push("frobnicate the quux");
      const box: { result?: Awaited<ReturnType<VoiceController["inject"]>> } = {};
      void r.controller.inject(AUDIO).then((x) => (box.result = x));
      await tick(r);
      expect(box.result).toBeUndefined();
      return box;
    }

    for (const phrase of ["stop", "Stop.", "cancel", "never mind"]) {
      it(`"${phrase}" ends it before it would have ended by itself`, async () => {
        const r = slowRig();
        const first = await startSlow(r);
        r.transcripts.push(phrase);
        expect(await r.controller.stopCheck(AUDIO)).toMatchObject({ ok: true, replies: ["Stopped"] });
        await tick(r);
        expect(first.result).toMatchObject({ ok: false });
        expect(first.result!.replies).toContain("Stopped");
      });
    }

    it("a tapped stop needs no transcription", async () => {
      const r = slowRig();
      const first = await startSlow(r);
      expect(r.controller.stopTap()).toMatchObject({ ok: true, replies: ["Stopped"] });
      await tick(r);
      expect(first.result).toMatchObject({ ok: false });
    });

    it("anything but a whole stop phrase leaves it running", async () => {
      const r = slowRig();
      const first = await startSlow(r);
      for (const phrase of ["open chrome", "stop the music", "don't stop", ""]) {
        r.transcripts.push(phrase);
        expect(await r.controller.stopCheck(AUDIO), phrase).toBeNull();
      }
      await tick(r);
      expect(first.result).toBeUndefined();
    });

    it("a clip too long to be a stop is not even transcribed", async () => {
      const r = slowRig();
      await startSlow(r);
      r.transcripts.push("stop");
      expect(await r.controller.stopCheck(new Float32Array(4 * SAMPLE_RATE))).toBeNull();
      expect(r.transcripts).toEqual(["stop"]);
    });

    it("checks one clip at a time", async () => {
      const r = slowRig();
      await startSlow(r);
      let say: (words: string) => void = () => {};
      r.transcripts.push(new Promise<string>((resolve) => (say = resolve)) as never, "stop");
      const one = r.controller.stopCheck(AUDIO);
      expect(await r.controller.stopCheck(AUDIO)).toBeNull();
      expect(r.transcripts).toEqual(["stop"]);
      say("hello");
      expect(await one).toBeNull();
    });

    it("a stop sent during one command never ends the next", async () => {
      const r = slowRig();
      await startSlow(r);
      let say: (words: string) => void = () => {};
      r.transcripts.push(new Promise<string>((resolve) => (say = resolve)) as never);
      const late = r.controller.stopCheck(AUDIO);
      r.controller.stopTap(); // the first one ends some other way
      await tick(r);
      const second = await startSlow(r);
      say("stop");
      expect(await late).toMatchObject({ replies: ["That had already finished."], stop: "late" });
      await tick(r);
      expect(second.result).toBeUndefined();
    });

    it("with nothing running it does no harm", async () => {
      const r = rig();
      await r.start();
      r.transcripts.push("stop");
      expect(await r.controller.stopCheck(AUDIO)).toMatchObject({ ok: true });
      expect(r.controller.stopTap()).toMatchObject({ ok: true });
      expect(r.controller.on).toBe(true);
      expect(r.opened).toEqual([]);
    });

    it("a stop said before the first command was understood ends it: nothing is opened", async () => {
      const r = rig();
      await r.start();
      let first: (words: string) => void = () => {};
      let second: (words: string) => void = () => {};
      r.transcripts.push(new Promise<string>((resolve) => (first = resolve)) as never, new Promise<string>((resolve) => (second = resolve)) as never);
      const box: { result?: Awaited<ReturnType<VoiceController["inject"]>> } = {};
      void r.controller.inject(AUDIO).then((x) => (box.result = x));
      const stop = r.controller.stopCheck(AUDIO);
      first("open chrome");
      await tick(r);
      expect(r.opened).toEqual([]); // held while the stop is still being checked
      second("stop");
      expect(await stop).toMatchObject({ ok: true, replies: ["Stopped"] });
      await tick(r);
      expect(r.opened).toEqual([]);
      expect(box.result).toMatchObject({ ok: false, replies: ["Stopped"] });
    });

    it("a stop that got here before its command, and is still being checked, ends that command", async () => {
      const r = rig();
      await r.start();
      let said: (words: string) => void = () => {};
      r.transcripts.push(new Promise<string>((resolve) => (said = resolve)) as never, "open chrome");
      const stop = r.controller.stopCheck(AUDIO);
      const box: { result?: Awaited<ReturnType<VoiceController["inject"]>> } = {};
      void r.controller.inject(AUDIO).then((x) => (box.result = x));
      await tick(r);
      expect(r.opened).toEqual([]);
      said("stop");
      expect(await stop).toMatchObject({ ok: true, replies: ["Stopped"], stop: "stopped" });
      await tick(r);
      expect(r.opened).toEqual([]);
      expect(box.result).toMatchObject({ ok: false, replies: ["Stopped"] });
    });

    it("a tapped stop answers at once while the command is still waiting to start", async () => {
      const r = rig({ brain: { status: new Promise(() => {}) as never } });
      r.transcripts.push("open chrome");
      const box: { result?: Awaited<ReturnType<VoiceController["inject"]>> } = {};
      void r.controller.inject(AUDIO).then((x) => (box.result = x));
      await tick(r);
      expect(box.result).toBeUndefined();
      r.controller.stopTap();
      await tick(r);
      expect(box.result).toMatchObject({ ok: false, replies: ["Stopped"] });
      expect(r.opened).toEqual([]);
    });

    /** The agent locks the PC through the real helper, and Windows' lock event arrives. */
    const locking = (op: "lock" | "sleep") => {
      const box: { r?: R } = {};
      const slots = (helper: ControlHelper): RunnerSlots => ({
        undoable: {
          tools: ["lock_pc"],
          run: async () => {
            void helper.power(op).catch(() => {});
            box.r!.controller.locked();
            return { ok: true, text: "Locked the PC." };
          },
        },
      });
      box.r = rig({
        brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [] } },
        agent: { turns: [{ call: { name: "lock_pc", args: {} } }], slots },
      });
      return box.r;
    };

    for (const op of ["lock", "sleep"] as const) {
      it(`a ${op} the command itself asked for is not a failure`, async () => {
        const r = locking(op);
        await r.start();
        const result = await inject(r, "lock my pc");
        expect(result).toMatchObject({ ok: true, replies: ["The PC is locked now."] });
        expect(r.controller.on).toBe(false);
      });
    }

    it("a spoken 'cancel' that only says no to the agent's question doesn't claim it stopped", async () => {
      const slots: RunnerSlots = { permanent: { tools: ["delete_to_recycle_bin"], run: async () => ({ ok: true, text: "moved" }) } };
      let finish: (turn: BrainTurn) => void = () => {};
      const r = rig({
        brain: { status: { ok: true, model: "qwen3:8b" }, answer: { steps: [] } },
        agent: { turns: [{ call: { name: "delete_to_recycle_bin", args: { path: "C:\\x.exe" } } }, new Promise<BrainTurn>((resolve) => (finish = resolve))], slots },
      });
      await r.start();
      r.transcripts.push("delete the file x dot exe");
      const box: { result?: Awaited<ReturnType<VoiceController["inject"]>> } = {};
      void r.controller.inject(AUDIO).then((x) => (box.result = x));
      // The question is up; the command has not been told yet (it looks every few ms).
      for (let i = 0; i < 5; i++) await settle();
      r.transcripts.push("cancel");
      expect(await r.controller.stopCheck(AUDIO)).toMatchObject({ ok: true, replies: ["Said no to that step. The rest carries on."], stop: "declined" });
      finish({ call: { name: "answer", args: { text: "Left it." } } });
      await tick(r);
      expect(box.result).toMatchObject({ ok: true });
      expect(box.result!.replies).not.toContain("Stopped");
    });

    const breaks: [string, (r: R) => void, string][] = [
      ["the helper exits", (r) => r.procs[0]!.exit(1), "The control helper stopped, so that didn't finish. Try it again."],
      ["the PC locks", (r) => r.controller.locked(), "The PC locked, so I stopped. Unlock it and try again."],
    ];
    for (const [what, breakIt, told] of breaks) {
      it(`when ${what} mid-command the phone hears that it failed, and why`, async () => {
        const r = slowRig();
        const first = await startSlow(r);
        breakIt(r);
        await tick(r);
        expect(first.result).toMatchObject({ ok: false });
        expect(first.result!.replies).toContain(told);
      });
    }
  });

  it("is not taken when the launcher bar is showing, or the wake word is missing (the microphone's own rules)", async () => {
    const barred = rig({ barVisible: () => true });
    expect(await inject(barred, "open chrome")).toMatchObject({ ok: false, replies: ["That wasn't taken as a command."] });
    expect(barred.opened).toEqual([]);
    const woken = rig({ wakeWord: "jev" });
    expect((await inject(woken, "open chrome")).ok).toBe(false);
    expect(woken.opened).toEqual([]);
    expect((await inject(woken, "jev open chrome")).ok).toBe(true);
    expect(woken.opened).toEqual(["chrome"]);
  });

  it("turns voice control on with the PC microphone OFF: only the phone's words count (Andrei: the PC mic heard the room)", async () => {
    const r = rig();
    const res = await inject(r, "open chrome", 30_000, true);
    expect(res.ok).toBe(true);
    expect(r.controller.on).toBe(true);
    const mics = (): unknown[] => r.overlays.flatMap((o) => o.inits()).map((i) => (i as { mic: boolean }).mic);
    expect(mics().length).toBeGreaterThan(0);
    expect(mics().every((m) => m === false)).toBe(true);
    // A second phone command doesn't open it either.
    await inject(r, "open spotify");
    expect(mics().every((m) => m === false)).toBe(true);
    r.timers.advance(10_000); // the reply goes; the idle pill says the PC mic is off
    expect(r.overlays[0]!.pill()).toBe("Phone commands · PC mic off");
  });

  it("keeps the microphone as it was when voice control was already on at the PC", async () => {
    const r = rig();
    await r.start();
    await inject(r, "open chrome");
    expect(r.overlays[0]!.inits()).toEqual([{ mic: true }]);
  });

  it("the voice shortcut after a phone command turns the PC microphone on (it doesn't turn voice control off)", async () => {
    const r = rig();
    await inject(r, "open chrome", 30_000, true);
    expect(r.overlays[0]!.inits()).toEqual([{ mic: false }]);
    r.controller.toggle();
    await settle();
    expect(r.controller.on).toBe(true);
    expect(r.overlays[0]!.inits().at(-1)).toEqual({ mic: true });
    r.controller.toggle(); // and the next press turns it off, as always
    await settle();
    expect(r.controller.on).toBe(false);
  });

  it("leaves the microphone path as it was: a spoken phrase after an injected one is handled the same", async () => {
    const r = rig();
    await r.start();
    await inject(r, "open chrome");
    await r.say("open spotify");
    expect(r.opened).toEqual(["chrome", "spotify"]);
    expect(r.overlays[0]!.draws().some((d) => d.pill?.text === "“open spotify”")).toBe(true); // the mic path still shows its echo
  });
});
