import { describe, expect, it } from "vitest";
import {
  ANSWER_WAIT_MS,
  CUE_MS,
  Executor,
  NUMBERS_SHOWN_MS,
  OPEN_SAME_WINDOW_MS,
  OPEN_WINDOW_WAIT_MS,
  PLAN_PREVIEW_MS,
  STEP_SETTLE_MS,
  type ExecutorPorts,
  type OpenResult,
  type Outcome,
} from "../src/core/control/executor";
import type { GroundResult } from "../src/core/control/ground";
import type { ControlHelperPort, FindReply, FocusReply, HitReply, InputReply, ScanReply, UiElement, WindowInfo } from "../src/core/control/helper";
import { ANSWER_MAX_MS } from "../src/core/agent/describe";
import { REFUSALS } from "../src/core/control/safety";
import type { ScreenInfo } from "../src/core/control/screens";
import type { KeyChord, Step } from "../src/core/control/steps";
import type { Rect } from "../src/core/screen/displays";
import type { Point } from "../src/core/screen/point";
import type { Logger } from "../src/core/log";

const OK: InputReply = { ok: true };
/** Longer than any question waits: the reading time on top of the answer time is capped. */
const UNANSWERED_MS = ANSWER_WAIT_MS + ANSWER_MAX_MS;
const SCREEN_1: ScreenInfo = { number: 1, id: 1, primary: true, bounds: { x: 0, y: 0, w: 1920, h: 1080 }, work: { x: 0, y: 0, w: 1920, h: 1040 } };
const SCREEN_2: ScreenInfo = { number: 2, id: 2, primary: false, bounds: { x: -1920, y: 0, w: 1920, h: 1080 }, work: { x: -1920, y: 0, w: 1920, h: 1040 } };

function win(hwnd: number, rect: Rect, extra: Partial<WindowInfo> = {}): WindowInfo {
  return { hwnd, pid: hwnd, process: `app${hwnd}.exe`, title: `Title ${hwnd}`, rect, minimized: false, maximized: false, elevated: false, foreground: false, ...extra };
}
function el(name: string, x = 100, y = 100): UiElement {
  return { type: "Button", name, rect: { x, y, w: 40, h: 20 }, enabled: true, editable: false, password: false };
}

/** A desktop: windows front to back, the elements inside each, the pointer, and a record of every call. */
class FakeHelper implements ControlHelperPort {
  wins: WindowInfo[] = [win(1, { x: 0, y: 0, w: 800, h: 600 }, { foreground: true })];
  elements = new Map<number, UiElement[]>();
  pointerAt: Point = { x: 500, y: 500 };
  calls: string[] = [];
  replies: Partial<Record<string, InputReply>> = {};
  moved: { hwnd: number; to: Rect }[] = [];
  clicks: { at: Point; button: string }[] = [];
  typed: { text: string; hwnd: number }[] = [];
  keyed: { chord: string; hwnd: number | null }[] = [];
  scrolls: { at: Point | null; notches: number }[] = [];
  fail = false;
  /** Runs when windows() is called the nth time (to make a window appear later). */
  onWindows: ((n: number) => void) | null = null;
  private windowCalls = 0;
  async windows(): Promise<WindowInfo[]> {
    if (this.fail) throw new Error("boom");
    this.windowCalls += 1;
    this.onWindows?.(this.windowCalls);
    return this.wins.map((w) => ({ ...w }));
  }
  async scan(hwnd: number): Promise<ScanReply> {
    this.calls.push("scan");
    return { window: this.wins.find((w) => w.hwnd === hwnd)!, elements: this.elements.get(hwnd) ?? [], truncated: false, ms: 1 };
  }
  async pointer(): Promise<Point> {
    return { ...this.pointerAt };
  }
  /** What a file search answers; the words asked for are recorded. */
  findReply: FindReply | "throw" = { ok: true, items: [] };
  finds: string[][] = [];
  async find(words: string[]): Promise<FindReply> {
    this.finds.push(words);
    if (this.findReply === "throw") throw new Error("helper does not know find");
    return this.findReply;
  }
  /** What the executor is told is at a point right before a click. Null: the front-most window there and its elements' names. */
  hitReply: ((at: Point) => HitReply) | null = null;
  hits: Point[] = [];
  /** The window each click was sent for. */
  clickedIn: number[] = [];
  async hit(at: Point): Promise<HitReply> {
    this.hits.push(at);
    if (this.hitReply) return this.hitReply(at);
    const holds = (r: Rect): boolean => at.x >= r.x && at.x < r.x + r.w && at.y >= r.y && at.y < r.y + r.h;
    const w = this.wins.find((x) => !x.minimized && holds(x.rect));
    if (!w) return { ok: false, reason: "gone" };
    return { ok: true, hwnd: w.hwnd, names: (this.elements.get(w.hwnd) ?? []).filter((e) => holds(e.rect)).map((e) => e.name), cut: false };
  }
  /** What has the keyboard; a function to change it between the question and the key. */
  focusReply: FocusReply | (() => FocusReply) = { ok: true, name: "OK", cut: false, editable: false, page: false };
  async focused(): Promise<FocusReply> {
    return typeof this.focusReply === "function" ? this.focusReply() : this.focusReply;
  }
  async click(at: Point, button: string, hwnd: number): Promise<InputReply> {
    this.clicks.push({ at, button });
    this.clickedIn.push(hwnd);
    this.pointerAt = at;
    return this.replies.click ?? OK;
  }
  async scroll(at: Point | null, notches: number): Promise<InputReply> {
    this.scrolls.push({ at, notches });
    return OK;
  }
  async type(text: string, hwnd: number): Promise<InputReply> {
    this.typed.push({ text, hwnd });
    return this.replies.type ?? OK;
  }
  async keys(chord: string, hwnd: number | null): Promise<InputReply> {
    this.keyed.push({ chord, hwnd });
    return OK;
  }
  async focus(hwnd: number): Promise<InputReply> {
    this.calls.push(`focus ${hwnd}`);
    const reply = this.replies.focus ?? OK;
    if (reply.ok) for (const w of this.wins) w.foreground = w.hwnd === hwnd;
    return reply;
  }
  async windowOp(hwnd: number, op: string): Promise<InputReply> {
    this.calls.push(`${op} ${hwnd}`);
    return OK;
  }
  async moveWindow(hwnd: number, to: Rect): Promise<InputReply> {
    this.moved.push({ hwnd, to });
    return this.replies.moveWindow ?? OK;
  }
}

interface Said {
  text: string;
  tone: string;
}

function rig() {
  const helper = new FakeHelper();
  let clock = 0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const said: Said[] = [];
  const cues: { rect: Rect; ms: number }[] = [];
  const badges: ({ n: number; rect: Rect }[] | null)[] = [];
  const logs: string[] = [];
  const state = {
    open: { status: "launched", count: 1, inBrowser: false } as OpenResult,
    ground: ((_t: string, els: UiElement[]) => ({ kind: "one", index: els.length > 0 ? 0 : 0, by: "name" })) as (t: string, e: UiElement[]) => GroundResult,
    helps: 0,
    opened: [] as string[],
    picks: [] as [string, number][],
    files: [] as string[],
    /** What the file port answers for a path: by default it opens it. */
    fileAnswer: (_path: string, _folder: boolean): OpenResult => ({ status: "launched", count: 1, inBrowser: false }),
    /** Each launch makes a new window (not in front), as a real app does. */
    launchWindow: false,
  };
  const launched = () => {
    if (state.launchWindow) helper.wins.push(win(50 + helper.wins.length, { x: 20, y: 20, w: 400, h: 300 }));
  };
  const log: Logger = {
    info: (e, d) => logs.push(JSON.stringify([e, d])),
    warn: (e, d) => logs.push(JSON.stringify([e, d])),
    error: (e, d) => logs.push(JSON.stringify([e, d])),
  };
  const ports: ExecutorPorts = {
    helper,
    screens: () => [SCREEN_1, SCREEN_2],
    open: async (what, pick) => {
      if (pick !== undefined) {
        state.picks.push([what, pick]);
        launched();
        return { status: "launched", count: 1, inBrowser: false } as OpenResult;
      }
      state.opened.push(what);
      if (state.open.status === "launched") launched();
      return state.open;
    },
    openFile: async (path, folder) => {
      const answer = state.fileAnswer(path, folder);
      if (answer.status === "launched") {
        state.files.push(path);
        launched();
      }
      return answer;
    },
    ground: async (t, els) => state.ground(t, els),
    ui: {
      say: (text, tone) => said.push({ text, tone }),
      cue: (rect, ms) => cues.push({ rect, ms }),
      hideCue: () => undefined,
      badges: (items) => badges.push(items),
    },
    showHelp: () => {
      state.helps += 1;
    },
    after: (ms, fn) => {
      const t = { at: clock + ms, fn, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
    now: () => clock,
    log,
  };
  const exec = new Executor(ports);
  const flush = () => new Promise<void>((r) => setImmediate(r));
  /** Moves the clock forward, firing timers in order and letting the run react between them. */
  async function tick(ms: number): Promise<void> {
    await flush();
    const end = clock + ms;
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock = Math.max(clock, due.at);
      due.live = false;
      due.fn();
      await flush();
    }
    clock = end;
    await flush();
  }
  function start(steps: Step[], source: "grammar" | "ai" | "agent" = "grammar") {
    const box: { outcome?: Outcome } = {};
    const promise = exec.run(steps, { source }).then((o) => {
      box.outcome = o;
      return o;
    });
    return { promise, box };
  }
  return { exec, helper, state, said, cues, badges, logs, tick, flush, start };
}

describe("typing, keys and the target window", () => {
  it("types into the foreground window, naming it", async () => {
    const r = rig();
    const { promise } = r.start([{ op: "type", text: "hello world" }]);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.typed).toEqual([{ text: "hello world", hwnd: 1 }]);
  });

  it("refuses with the fixed pill text when the helper says a password box has focus", async () => {
    const r = rig();
    r.helper.replies.type = { ok: false, reason: "password" };
    expect(await r.start([{ op: "type", text: "secret" }]).promise).toEqual({ ok: false, reason: "password" });
    expect(r.said.at(-1)).toEqual({ text: REFUSALS.password, tone: "warn" });
  });

  it("does not act on an administrator window", async () => {
    const r = rig();
    r.helper.wins[0]!.elevated = true;
    expect(await r.start([{ op: "type", text: "x" }]).promise).toEqual({ ok: false, reason: "elevated" });
    expect(r.helper.typed).toEqual([]);
  });

  it("presses a key chord against the target window", async () => {
    const r = rig();
    await r.start([{ op: "press", keys: "ctrl+c" }]).promise;
    expect(r.helper.keyed).toEqual([{ chord: "ctrl+c", hwnd: 1 }]);
  });

  it("maps a helper that throws to the helper code", async () => {
    const r = rig();
    r.helper.fail = true;
    expect(await r.start([{ op: "type", text: "x" }]).promise).toEqual({ ok: false, reason: "helper" });
  });

  it("after 'screen two' the next step goes to the front-most window on that screen", async () => {
    const r = rig();
    r.helper.wins = [
      win(1, { x: 0, y: 0, w: 800, h: 600 }, { foreground: true }),
      win(2, { x: -1500, y: 100, w: 800, h: 600 }, { minimized: true }),
      win(3, { x: -1500, y: 100, w: 800, h: 600 }),
      win(4, { x: -1600, y: 200, w: 800, h: 600 }),
    ];
    const { promise } = r.start([{ op: "focusScreen", screen: 2 }, { op: "type", text: "hi" }]);
    await r.tick(STEP_SETTLE_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.calls).toContain("focus 3");
    expect(r.helper.typed).toEqual([{ text: "hi", hwnd: 3 }]);
  });

  it("fails with no_window when the screen has none", async () => {
    const r = rig();
    expect(await r.start([{ op: "focusScreen", screen: 2 }]).promise).toEqual({ ok: false, reason: "no_window" });
  });

  it("switches to a window by name", async () => {
    const r = rig();
    r.helper.wins.push(win(7, { x: 0, y: 0, w: 10, h: 10 }, { process: "discord.exe", title: "General" }));
    expect(await r.start([{ op: "focus", what: "discord" }]).promise).toEqual({ ok: true });
    expect(r.helper.calls).toContain("focus 7");
    expect(await r.start([{ op: "focus", what: "slack" }]).promise).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("a run stays with its window (guardrail 7)", () => {
  const OTHER_APP = 2;

  it("a key after typing is sent for the window that was typed into, even if another app is in front by then", async () => {
    const r = rig();
    r.helper.wins.push(win(OTHER_APP, { x: 0, y: 0, w: 400, h: 300 }));
    const { promise } = r.start([{ op: "type", text: "hello" }, { op: "press", keys: "enter" }]);
    await r.flush();
    // A chat window pops up and takes the front between the two steps.
    for (const w of r.helper.wins) w.foreground = w.hwnd === OTHER_APP;
    await r.tick(STEP_SETTLE_MS);
    await promise;
    // The helper is asked for window 1, so it refuses with "changed" instead of pressing Enter in the chat.
    expect(r.helper.keyed).toEqual([{ chord: "enter", hwnd: 1 }]);
  });

  it("follows the same app's own new window or dialog", async () => {
    const r = rig();
    const { promise } = r.start([{ op: "press", keys: "ctrl+n" }, { op: "type", text: "hello" }]);
    await r.flush();
    // Ctrl+N opened a second window of the same app (same process), now in front.
    r.helper.wins[0]!.foreground = false;
    r.helper.wins.unshift(win(8, { x: 50, y: 50, w: 800, h: 600 }, { pid: 1, foreground: true }));
    await r.tick(STEP_SETTLE_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.typed).toEqual([{ text: "hello", hwnd: 8 }]);
  });

  it("when its window closed and the same app has another in front, carries on there; otherwise 'gone'", async () => {
    const r = rig();
    const first = r.start([{ op: "press", keys: "enter" }, { op: "type", text: "a" }]);
    await r.flush();
    r.helper.wins = [win(8, { x: 0, y: 0, w: 800, h: 600 }, { pid: 1, foreground: true })];
    await r.tick(STEP_SETTLE_MS);
    expect(await first.promise).toEqual({ ok: true });
    expect(r.helper.typed).toEqual([{ text: "a", hwnd: 8 }]);

    const second = r.start([{ op: "press", keys: "enter" }, { op: "type", text: "b" }]);
    await r.flush();
    r.helper.wins = [win(OTHER_APP, { x: 0, y: 0, w: 800, h: 600 }, { foreground: true })];
    await r.tick(STEP_SETTLE_MS);
    expect(await second.promise).toEqual({ ok: false, reason: "gone" });
    expect(r.helper.typed).toHaveLength(1);
  });
});

describe("open, then a step that needs the app's window", () => {
  it("waits for the new window, brings it to the front, and the next step goes to it", async () => {
    const r = rig();
    r.helper.onWindows = (n) => {
      if (n === 3) r.helper.wins.push(win(9, { x: 10, y: 10, w: 500, h: 400 }));
    };
    const { promise } = r.start([{ op: "open", what: "notepad" }, { op: "type", text: "hi" }]);
    await r.tick(3000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.calls).toContain("focus 9");
    expect(r.helper.typed).toEqual([{ text: "hi", hwnd: 9 }]);
  });

  it("takes an app that reused its window once that window has come to the front", async () => {
    const r = rig();
    r.helper.wins.push(win(5, { x: 0, y: 0, w: 100, h: 100 }));
    r.helper.onWindows = (n) => {
      if (n >= 2) for (const w of r.helper.wins) w.foreground = w.hwnd === 5;
    };
    const { promise } = r.start([{ op: "open", what: "spotify" }, { op: "press", keys: "space" }]);
    await r.tick(3000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "space", hwnd: 5 }]);
  });

  it("takes the front window when the launch changed its title (a new tab in the browser that was in front)", async () => {
    const r = rig();
    r.state.open = { status: "launched", count: 1, inBrowser: true };
    r.helper.wins[0]!.process = "chrome";
    r.helper.onWindows = (n) => {
      if (n >= 2) r.helper.wins[0]!.title = "A new page";
    };
    const { promise } = r.start([{ op: "open", what: "youtube" }, { op: "type", text: "lofi" }]);
    await r.tick(OPEN_SAME_WINDOW_MS - 400);
    expect(r.helper.typed).toEqual([]); // not before a new window has had its chance
    await r.tick(2000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.typed).toEqual([{ text: "lofi", hwnd: 1 }]);
  });

  it("never takes a front window that only renamed itself for an app launch, or for a page when it is not Chrome", async () => {
    // Discord in front adds "(1)" to its title while Notepad is still starting: the note must not go to Discord.
    for (const [open, process] of [[{ status: "launched", count: 1, inBrowser: false }, "chrome"], [{ status: "launched", count: 1, inBrowser: true }, "Discord.exe"]] as const) {
      const r = rig();
      r.state.open = open;
      r.helper.wins[0]!.process = process;
      r.helper.onWindows = (n) => {
        if (n >= 2) r.helper.wins[0]!.title = "(1) Discord";
      };
      const { promise } = r.start([{ op: "open", what: "notepad" }, { op: "type", text: "my note" }, { op: "press", keys: "enter" }]);
      await r.tick(OPEN_WINDOW_WAIT_MS + 1000);
      expect(await promise).toEqual({ ok: false, reason: "no_window" });
      expect(r.helper.typed).toEqual([]);
      expect(r.helper.keyed).toEqual([]);
    }
  });

  it("stops with no_window when nothing new shows up, and never types into the window that was in front", async () => {
    const r = rig();
    const { promise } = r.start([{ op: "open", what: "slowapp" }, { op: "type", text: "hi" }, { op: "press", keys: "enter" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS + 1000);
    expect(await promise).toEqual({ ok: false, reason: "no_window" });
    expect(r.helper.typed).toEqual([]);
    expect(r.helper.keyed).toEqual([]);
  });

  it("does not wait between two apps", async () => {
    const r = rig();
    r.state.launchWindow = true;
    const { promise } = r.start([{ op: "open", what: "spotify" }, { op: "open", what: "discord" }]);
    await r.tick(2000);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual(["spotify", "discord"]);
  });
});

describe("open", () => {
  it("without a screen launches, waits for its window and brings it to the front", async () => {
    const r = rig();
    r.state.launchWindow = true;
    const { promise } = r.start([{ op: "open", what: "chrome" }]);
    await r.tick(1000);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual(["chrome"]);
    expect(r.helper.moved).toEqual([]);
    expect(r.helper.calls.filter((c) => c.startsWith("focus"))).toHaveLength(1);
  });

  it("maps the launcher's answers to fixed codes", async () => {
    const r = rig();
    for (const [status, reason] of [["unsure", "unsure_open"], ["none", "none_open"], ["failed", "launch_failed"]] as const) {
      r.state.open = status === "unsure" ? { status, choices: [] } : { status };
      expect(await r.start([{ op: "open", what: "x" }]).promise).toEqual({ ok: false, reason });
    }
  });

  it("when not sure, lists the choices and opens the one whose number is said", async () => {
    const r = rig();
    r.state.launchWindow = true;
    r.state.open = { status: "unsure", choices: ["Notepad", "Notepad++"] };
    const { promise } = r.start([{ op: "open", what: "no pad" }]);
    await r.tick(10);
    expect(r.said.at(-1)).toEqual({ text: "Which one? 1 Notepad, 2 Notepad++. Say a number", tone: "info" });
    expect(r.exec.awaitingNumber).toBe(true);
    expect(await r.exec.run([{ op: "clickNumber", n: 2, button: "left" }], { source: "grammar" })).toEqual({ ok: true });
    await r.tick(5000);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.picks).toEqual([["no pad", 1]]);
    expect(r.exec.awaitingNumber).toBe(false);
  });

  it("a choice not answered in time, or a number not on the list, opens nothing", async () => {
    const r = rig();
    r.state.open = { status: "unsure", choices: ["Notepad", "Notepad++"] };
    const late = r.start([{ op: "open", what: "no pad" }]);
    await r.tick(UNANSWERED_MS + 100);
    expect(await late.promise).toEqual({ ok: false, reason: "timeout" });

    const wrong = r.start([{ op: "open", what: "no pad" }]);
    await r.tick(10);
    await r.exec.run([{ op: "clickNumber", n: 3, button: "left" }], { source: "grammar" });
    expect(await wrong.promise).toEqual({ ok: false, reason: "unsure_open" });
    expect(r.state.picks).toEqual([]);
  });

  it("finds a file by name when the launcher has nothing: one openable match opens and the pill says which", async () => {
    const r = rig();
    r.state.launchWindow = true;
    r.state.open = { status: "none" };
    r.helper.findReply = { ok: true, items: [{ path: String.raw`C:\Users\a\Documents\English essay.docx`, folder: false }] };
    const { promise } = r.start([{ op: "open", what: "my english essay" }]);
    await r.tick(5000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.finds).toEqual([["english", "essay"]]);
    expect(r.state.files).toEqual([String.raw`C:\Users\a\Documents\English essay.docx`]);
    expect(r.said.at(-1)).toEqual({ text: "Opened English essay.docx (Documents)", tone: "ok" });
  });

  it("'open my essay in word' searches for the essay and opens it with its default app", async () => {
    const r = rig();
    r.state.launchWindow = true;
    r.state.open = { status: "none" };
    r.helper.findReply = { ok: true, items: [{ path: String.raw`C:\Users\a\Documents\English essay.docx`, folder: false }] };
    const { promise } = r.start([{ op: "open", what: "english essay in word" }]);
    await r.tick(5000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.finds).toEqual([["english", "essay"]]);
    expect(r.state.files).toEqual([String.raw`C:\Users\a\Documents\English essay.docx`]);
  });

  it("the one file whose name holds every spoken word opens at once, beside unsure guesses", async () => {
    const r = rig();
    r.state.launchWindow = true;
    r.state.open = { status: "unsure", choices: ["Lessons", "Leash", "Release Notes", "Least", "Demo Player"] };
    r.helper.findReply = {
      ok: true,
      items: [
        { path: String.raw`C:\a\Lease.txt`, folder: false },
        { path: String.raw`C:\a\Lease (demo).txt`, folder: false },
      ],
    };
    const { promise } = r.start([{ op: "open", what: "lease demo" }]);
    await r.tick(5000);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.files).toEqual([String.raw`C:\a\Lease (demo).txt`]);
    expect(r.state.picks).toEqual([]);
    expect(r.said.some((m) => m.text.startsWith("Which one?"))).toBe(false);
    expect(r.said.at(-1)).toEqual({ text: "Opened Lease (demo).txt (a)", tone: "ok" });
  });

  it("an app or website named exactly as said stays in front of the one named file", async () => {
    const r = rig();
    r.state.open = { status: "unsure", choices: ["Website: YouTube · School", "Demo Player"] };
    r.helper.findReply = { ok: true, items: [{ path: String.raw`C:\a\youtube notes.txt`, folder: false }] };
    const picking = r.start([{ op: "open", what: "youtube" }]);
    await r.tick(10);
    expect(r.said.at(-1)?.text).toBe("Which one? 1 Website: YouTube · School, 2 youtube notes.txt (a). Say a number");
    await r.exec.run([{ op: "clickNumber", n: 1, button: "left" }], { source: "grammar" });
    await r.tick(OPEN_WINDOW_WAIT_MS + 1000);
    expect(await picking.promise).toEqual({ ok: true });
    expect(r.state.picks).toEqual([["youtube", 0]]);
  });

  it("a browser page named like the words is left out beside a named file, which opens at once", async () => {
    const r = rig();
    r.state.launchWindow = true;
    r.state.open = { status: "unsure", choices: ["Page: Lease demo notes"] };
    r.helper.findReply = { ok: true, items: [{ path: String.raw`C:\a\Lease (demo).txt`, folder: false }] };
    const { promise } = r.start([{ op: "open", what: "lease demo" }]);
    await r.tick(5000);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.files).toEqual([String.raw`C:\a\Lease (demo).txt`]);
  });

  it("two files whose names hold every spoken word are the card, with those files only", async () => {
    const r = rig();
    r.state.launchWindow = true;
    r.state.open = { status: "unsure", choices: ["Notepad"] };
    r.helper.findReply = {
      ok: true,
      items: [
        { path: String.raw`C:\a\Lease.txt`, folder: false },
        { path: String.raw`C:\a\Lease (demo).txt`, folder: false },
        { path: String.raw`C:\demo\lease DEMO.pdf`, folder: false },
      ],
    };
    const picking = r.start([{ op: "open", what: "lease demo" }]);
    await r.tick(10);
    expect(r.said.at(-1)?.text).toBe("Which one? 1 Lease (demo).txt (a), 2 lease DEMO.pdf (demo). Say a number");
    await r.exec.run([{ op: "clickNumber", n: 2, button: "left" }], { source: "grammar" });
    await r.tick(5000);
    expect(await picking.promise).toEqual({ ok: true });
    expect(r.state.files).toEqual([String.raw`C:\demo\lease DEMO.pdf`]);
  });

  it("several matches, or apps and files together, are numbered choices (apps first)", async () => {
    const r = rig();
    r.state.launchWindow = true;
    r.state.open = { status: "unsure", choices: ["Notepad"] };
    r.helper.findReply = {
      ok: true,
      items: [
        { path: String.raw`C:\a\notes.txt`, folder: false },
        { path: String.raw`D:\notes`, folder: true },
      ],
    };
    // "note" is not a whole word of either name, so neither file goes ahead of the app.
    const first = r.start([{ op: "open", what: "note" }]);
    await r.tick(10);
    expect(r.said.at(-1)?.text).toBe("Which one? 1 Notepad, 2 notes.txt (a), 3 notes. Say a number");
    await r.exec.run([{ op: "clickNumber", n: 3, button: "left" }], { source: "grammar" });
    await r.tick(5000);
    expect(await first.promise).toEqual({ ok: true });
    expect(r.state.files).toEqual([String.raw`D:\notes`]);

    const second = r.start([{ op: "open", what: "note" }]);
    await r.tick(10);
    await r.exec.run([{ op: "clickNumber", n: 1, button: "left" }], { source: "grammar" });
    await r.tick(5000);
    expect(await second.promise).toEqual({ ok: true });
    expect(r.state.picks).toEqual([["note", 0]]);
  });

  it("never offers or opens programs, scripts or shortcuts found by name", async () => {
    const r = rig();
    r.state.open = { status: "none" };
    r.helper.findReply = {
      ok: true,
      items: ["setup.exe", "run.bat", "x.ps1", "x.lnk", "essay.docx.exe", "x.pdf:evil.exe"].map((n) => ({ path: "C:\\a\\" + n, folder: false })),
    };
    const { promise } = r.start([{ op: "open", what: "setup" }]);
    await r.tick(5000);
    expect(await promise).toEqual({ ok: false, reason: "none_open" });
    expect(r.state.files).toEqual([]);
  });

  it("without a usable search (index off, or only filler words) it answers as before", async () => {
    const r = rig();
    r.state.open = { status: "none" };
    r.helper.findReply = { ok: false, reason: "blocked" };
    expect(await r.start([{ op: "open", what: "essay" }]).promise).toEqual({ ok: false, reason: "none_open" });
    expect(await r.start([{ op: "open", what: "my file" }]).promise).toEqual({ ok: false, reason: "none_open" });
    expect(r.helper.finds).toEqual([["essay"]]);
    // A search that fails outright is no files, not a broken helper: the app choices still work.
    r.helper.findReply = "throw";
    expect(await r.start([{ op: "open", what: "essay" }]).promise).toEqual({ ok: false, reason: "none_open" });
    r.state.open = { status: "unsure", choices: ["Notepad", "Notepad++"] };
    const choosing = r.start([{ op: "open", what: "note" }]);
    await r.tick(10);
    expect(r.said.at(-1)?.text).toBe("Which one? 1 Notepad, 2 Notepad++. Say a number");
    r.exec.cancel("voice");
    await choosing.promise;
  });

  it("a step the agent glue marked as a file goes to the file port, with no name search or card", async () => {
    const r = rig();
    r.state.launchWindow = true;
    const path = String.raw`C:\Users\a\OneDrive\Documents\Lease (demo).txt`;
    const { promise } = r.start([{ op: "open", what: path, file: { folder: false } }], "agent");
    await r.tick(5000);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.files).toEqual([path]);
    expect(r.state.opened).toEqual([]);
    expect(r.helper.finds).toEqual([]);
    expect(r.said.at(-1)).toEqual({ text: "Opened Lease (demo).txt (Documents)", tone: "ok" });
  });

  it("a marked path the file port turns down is not found", async () => {
    const r = rig();
    r.state.fileAnswer = () => ({ status: "none" });
    expect(await r.start([{ op: "open", what: String.raw`C:\a\gone.txt`, file: { folder: false } }], "agent").promise).toEqual({ ok: false, reason: "none_open" });
    expect(r.state.opened).toEqual([]);
  });

  it("an unmarked path, as a spoken phrase or a planner step would give it, never reaches the file port", async () => {
    const r = rig();
    r.state.open = { status: "none" };
    r.helper.findReply = { ok: true, items: [] };
    const { promise } = r.start([{ op: "open", what: String.raw`C:\a\b.txt` }]);
    await r.tick(5000);
    expect(await promise).toEqual({ ok: false, reason: "none_open" });
    expect(r.state.files).toEqual([]);
  });

  it("with a screen waits for the new window and moves it onto the screen's work area", async () => {
    const r = rig();
    r.helper.onWindows = (n) => {
      if (n === 4) r.helper.wins.unshift(win(9, { x: 10, y: 10, w: 500, h: 400 }));
    };
    const { promise } = r.start([{ op: "open", what: "notepad", screen: 2 }]);
    await r.tick(2000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.moved).toEqual([{ hwnd: 9, to: SCREEN_2.work }]);
  });

  it("a file found by name, or a numbered choice, also lands on the screen that was asked for", async () => {
    const file = rig();
    file.state.open = { status: "none" };
    file.helper.findReply = { ok: true, items: [{ path: String.raw`C:\a\Essay.docx`, folder: false }] };
    file.helper.onWindows = (n) => {
      if (n === 3) file.helper.wins.unshift(win(9, { x: 10, y: 10, w: 500, h: 400 }));
    };
    const opened = file.start([{ op: "open", what: "essay", screen: 2 }]);
    await file.tick(3000);
    expect(await opened.promise).toEqual({ ok: true });
    expect(file.helper.moved).toEqual([{ hwnd: 9, to: SCREEN_2.work }]);

    const choice = rig();
    choice.state.open = { status: "unsure", choices: ["Notepad", "Notepad++"] };
    const picking = choice.start([{ op: "open", what: "note", screen: 2 }]);
    await choice.tick(10);
    choice.helper.wins.unshift(win(9, { x: 10, y: 10, w: 500, h: 400 }));
    await choice.exec.run([{ op: "clickNumber", n: 1, button: "left" }], { source: "grammar" });
    await choice.tick(3000);
    expect(await picking.promise).toEqual({ ok: true });
    expect(choice.state.picks).toEqual([["note", 0]]);
    expect(choice.helper.moved).toEqual([{ hwnd: 9, to: SCREEN_2.work }]);
  });

  it("moves the window that took the foreground when no new window shows up", async () => {
    const r = rig();
    // Existing window 5 comes to the front (an app that reused its window).
    r.helper.wins.push(win(5, { x: 0, y: 0, w: 100, h: 100 }));
    const { promise } = r.start([{ op: "open", what: "spotify", screen: 2 }]);
    r.helper.onWindows = (n) => {
      if (n >= 3) {
        for (const w of r.helper.wins) w.foreground = w.hwnd === 5;
      }
    };
    await r.tick(OPEN_WINDOW_WAIT_MS + 1000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.moved.map((m) => m.hwnd)).toEqual([5]);
  });

  it("is ok with a note when no window can be found to move", async () => {
    const r = rig();
    const { promise } = r.start([{ op: "open", what: "x", screen: 2 }]);
    await r.tick(OPEN_WINDOW_WAIT_MS + 1000);
    expect(await promise).toEqual({ ok: true });
    expect(r.said.at(-1)).toEqual({ text: "Opened, but couldn't find its window to move", tone: "ok" });
    expect(r.helper.moved).toEqual([]);
  });

  it("an unknown screen is not_found", async () => {
    const r = rig();
    expect(await r.start([{ op: "open", what: "x", screen: 5 }]).promise).toEqual({ ok: false, reason: "not_found" });
    expect(r.state.opened).toEqual([]);
  });
});

describe("click", () => {
  function withButtons(r: ReturnType<typeof rig>, names: string[]) {
    r.helper.elements.set(1, names.map((n, i) => el(n, 100 + i * 100, 100)));
  }

  it("shows the ring for 600 ms, then clicks the middle of the element", async () => {
    const r = rig();
    withButtons(r, ["Sign in"]);
    const { promise, box } = r.start([{ op: "click", what: "sign in", button: "left" }]);
    await r.tick(CUE_MS - 1);
    expect(r.helper.clicks).toEqual([]);
    expect(r.cues).toEqual([{ rect: { x: 100, y: 100, w: 40, h: 20 }, ms: CUE_MS }]);
    await r.tick(2);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.clicks).toEqual([{ at: { x: 120, y: 110 }, button: "left" }]);
    expect(box.outcome).toEqual({ ok: true });
  });

  it("not found when grounding finds nothing or points outside the list", async () => {
    const r = rig();
    withButtons(r, ["Sign in"]);
    r.state.ground = () => ({ kind: "none" });
    expect(await r.start([{ op: "click", what: "x", button: "left" }]).promise).toEqual({ ok: false, reason: "not_found" });
    r.state.ground = () => ({ kind: "one", index: 7, by: "ai" });
    expect(await r.start([{ op: "click", what: "x", button: "left" }]).promise).toEqual({ ok: false, reason: "not_found" });
    expect(r.helper.clicks).toEqual([]);
  });

  it("cancels when the mouse moves while the ring shows", async () => {
    const r = rig();
    withButtons(r, ["Sign in"]);
    const { promise } = r.start([{ op: "click", what: "sign in", button: "left" }]);
    await r.tick(100);
    r.helper.pointerAt = { x: 900, y: 900 };
    await r.tick(CUE_MS);
    expect(await promise).toEqual({ ok: false, reason: "mouse" });
    expect(r.helper.clicks).toEqual([]);
  });

  it("a risky name waits for confirm before the ring", async () => {
    const r = rig();
    withButtons(r, ["Delete account"]);
    const { promise } = r.start([{ op: "click", what: "delete", button: "left" }]);
    await r.tick(5000);
    expect(r.exec.awaitingConfirm).toBe(true);
    expect(r.helper.clicks).toEqual([]);
    expect(r.exec.confirm()).toBe(true);
    await r.tick(CUE_MS + 1);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.clicks).toHaveLength(1);
    expect(r.exec.awaitingConfirm).toBe(false);
  });

  it("a risky click that is not confirmed in 10 s times out and does not click", async () => {
    const r = rig();
    withButtons(r, ["Send"]);
    const { promise } = r.start([{ op: "click", what: "send", button: "left" }]);
    await r.tick(UNANSWERED_MS + 1);
    expect(await promise).toEqual({ ok: false, reason: "timeout" });
    expect(r.helper.clicks).toEqual([]);
    expect(r.exec.confirm()).toBe(false);
  });

  it("cancel while a confirm waits stops it", async () => {
    const r = rig();
    withButtons(r, ["Buy now"]);
    const { promise } = r.start([{ op: "click", what: "buy", button: "left" }]);
    await r.tick(100);
    r.exec.cancel("voice");
    expect(await promise).toEqual({ ok: false, reason: "cancelled" });
    expect(r.exec.busy).toBe(false);
    expect(r.said.at(-1)).toEqual({ text: REFUSALS.cancelled, tone: "info" });
  });

  it("sends the click for the window that was scanned, after asking what is at the point", async () => {
    const r = rig();
    withButtons(r, ["Sign in"]);
    const { promise } = r.start([{ op: "click", what: "sign in", button: "left" }]);
    await r.tick(CUE_MS + 1);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.hits).toEqual([{ x: 120, y: 110 }]);
    expect(r.helper.clickedIn).toEqual([1]);
  });

  it("does not click when another window is at the point by then", async () => {
    const r = rig();
    withButtons(r, ["Sign in"]);
    r.helper.hitReply = () => ({ ok: true, hwnd: 2, names: ["Sign in"], cut: false });
    const { promise } = r.start([{ op: "click", what: "sign in", button: "left" }]);
    await r.tick(CUE_MS + 1);
    expect(await promise).toEqual({ ok: false, reason: "changed" });
    expect(r.helper.clicks).toEqual([]);
  });

  it("does not click when what is at the point cannot be read, or is an admin window", async () => {
    // "blocked" from the hit test means it could not be read: the pill says that, not "Windows wouldn't let me".
    for (const [reason, code] of [["blocked", "unreadable"], ["elevated", "elevated"], ["gone", "gone"]] as const) {
      const r = rig();
      withButtons(r, ["Sign in"]);
      r.helper.hitReply = () => ({ ok: false, reason });
      const { promise } = r.start([{ op: "click", what: "sign in", button: "left" }]);
      await r.tick(CUE_MS + 1);
      expect(await promise).toEqual({ ok: false, reason: code });
      expect(r.helper.clicks).toEqual([]);
    }
    expect(REFUSALS.unreadable).toMatch(/couldn't check/);
  });

  it("asks for confirm when the thing at the point has become risky since it was read (Next is now Pay now)", async () => {
    const r = rig();
    withButtons(r, ["Next"]);
    r.helper.hitReply = () => ({ ok: true, hwnd: 1, names: ["Pay now"], cut: false });
    const { promise } = r.start([{ op: "click", what: "next", button: "left" }]);
    await r.tick(CUE_MS + 100);
    expect(r.exec.awaitingConfirm).toBe(true);
    expect(r.helper.clicks).toEqual([]);
    expect(r.exec.confirm()).toBe(true);
    await r.tick(CUE_MS + 10);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.clicks).toHaveLength(1);

    const again = rig();
    withButtons(again, ["Next"]);
    again.helper.hitReply = () => ({ ok: true, hwnd: 1, names: ["Next", "Delete everything"], cut: false });
    const unanswered = again.start([{ op: "click", what: "next", button: "left" }]);
    await again.tick(CUE_MS + UNANSWERED_MS + 100);
    expect(await unanswered.promise).toEqual({ ok: false, reason: "timeout" });
    expect(again.helper.clicks).toEqual([]);
  });

  it("after a late confirm the ring shows again, and moving the mouse then still stops the click", async () => {
    const r = rig();
    withButtons(r, ["Next"]);
    r.helper.hitReply = () => ({ ok: true, hwnd: 1, names: ["Pay now"], cut: false });
    const { promise } = r.start([{ op: "click", what: "next", button: "left" }]);
    await r.tick(CUE_MS + 100);
    expect(r.exec.awaitingConfirm).toBe(true);
    const cuesBefore = r.cues.length;
    r.exec.confirm();
    await r.tick(10);
    expect(r.cues.length).toBeGreaterThan(cuesBefore); // the ring again, before the click
    r.helper.pointerAt = { x: 900, y: 900 };
    await r.tick(CUE_MS + 10);
    expect(await promise).toEqual({ ok: false, reason: "mouse" });
    expect(r.helper.clicks).toEqual([]);
  });

  it("a name the helper had to cut needs confirm: a risky word may be past the cut", async () => {
    const r = rig();
    r.helper.elements.set(1, [{ ...el("A very long row label"), cut: true }]);
    const { promise } = r.start([{ op: "click", what: "row", button: "left" }]);
    await r.tick(100);
    expect(r.exec.awaitingConfirm).toBe(true);
    r.exec.cancel("voice");
    expect(await promise).toEqual({ ok: false, reason: "cancelled" });

    const late = rig();
    withButtons(late, ["Next"]);
    late.helper.hitReply = () => ({ ok: true, hwnd: 1, names: ["x"], cut: true });
    const waiting = late.start([{ op: "click", what: "next", button: "left" }]);
    await late.tick(CUE_MS + 100);
    expect(late.exec.awaitingConfirm).toBe(true);
    late.exec.cancel("voice");
    await waiting.promise;
    expect(late.helper.clicks).toEqual([]);
  });

  it("a confirm counts only for what it was asked about: something else there by click time ends the run", async () => {
    // Confirmed "Delete draft", but the point now holds another button.
    const r = rig();
    withButtons(r, ["Delete draft"]);
    const { promise } = r.start([{ op: "click", what: "delete draft", button: "left" }]);
    await r.tick(1000);
    r.helper.hitReply = () => ({ ok: true, hwnd: 1, names: ["Delete account"], cut: false });
    r.exec.confirm();
    await r.tick(CUE_MS + 10);
    // Same window, different thing: the pill says what really happened, not "another window came to the front".
    expect(await promise).toEqual({ ok: false, reason: "moved" });
    expect(REFUSALS.moved).toMatch(/changed/);
    expect(r.helper.clicks).toEqual([]);

    // Asked late about "Pay now"; by the time the yes came, something else again is there.
    const late = rig();
    withButtons(late, ["Next"]);
    late.helper.hitReply = () => ({ ok: true, hwnd: 1, names: ["Pay now"], cut: false });
    const waiting = late.start([{ op: "click", what: "next", button: "left" }]);
    await late.tick(CUE_MS + 100);
    late.helper.hitReply = () => ({ ok: true, hwnd: 1, names: ["Transfer all"], cut: false });
    late.exec.confirm();
    await late.tick(CUE_MS + 10);
    expect(await waiting.promise).toEqual({ ok: false, reason: "moved" });
    expect(late.helper.clicks).toEqual([]);
  });

  it("a confirmed risky click is not asked about twice", async () => {
    const r = rig();
    withButtons(r, ["Delete account"]);
    const { promise } = r.start([{ op: "click", what: "delete", button: "left" }]);
    await r.tick(1000);
    r.exec.confirm();
    await r.tick(CUE_MS + 10);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.clickedIn).toEqual([1]);
  });

  it("several matches get badges; saying a number while the run waits clicks that one", async () => {
    const r = rig();
    withButtons(r, ["Download a", "Download b", "Download c"]);
    r.state.ground = () => ({ kind: "many", indexes: [0, 2] });
    const { promise } = r.start([{ op: "click", what: "download", button: "double" }]);
    await r.tick(50);
    expect(r.badges.at(-1)).toEqual([
      { n: 1, rect: { x: 100, y: 100, w: 40, h: 20 } },
      { n: 2, rect: { x: 300, y: 100, w: 40, h: 20 } },
    ]);
    expect(r.exec.numbersShown).toBe(true);
    expect(await r.exec.run([{ op: "clickNumber", n: 2, button: "left" }], { source: "grammar" })).toEqual({ ok: true });
    await r.tick(CUE_MS + 1);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.clicks).toEqual([{ at: { x: 320, y: 110 }, button: "double" }]);
    expect(r.badges.at(-1)).toBeNull();
    expect(r.exec.numbersShown).toBe(false);
  });

  it("no number in 10 s ends with timeout and removes the badges", async () => {
    const r = rig();
    withButtons(r, ["a", "b"]);
    r.state.ground = () => ({ kind: "many", indexes: [0, 1] });
    const { promise } = r.start([{ op: "click", what: "x", button: "left" }]);
    await r.tick(UNANSWERED_MS + 1);
    expect(await promise).toEqual({ ok: false, reason: "timeout" });
    expect(r.badges.at(-1)).toBeNull();
  });
});

describe("show numbers", () => {
  it("names each number in the reply, one plain line, and says no \"Done\" over the list", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("Save, now", 10, 10), el("2) “Open”\nfile\u200b", 200, 10), el("", 300, 10), el("a".repeat(80), 400, 10)]);
    await r.start([{ op: "showNumbers" }]).promise;
    expect(r.said.map((s) => s.text)).toEqual([`Numbers: 1 Save now, 2 2 'Open' file, 3 (no name), 4 ${"a".repeat(29)}…. Say a number`]);
  });

  it("a name with several dots after a digit can't pass for the next number", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("Save 3.. now", 10, 10), el("Two", 200, 10)]);
    await r.start([{ op: "showNumbers" }]).promise;
    expect(r.said.at(-1)!.text).toBe("Numbers: 1 Save 3 now, 2 Two. Say a number");
  });

  it("names thirty and counts the rest", async () => {
    const r = rig();
    r.helper.elements.set(1, Array.from({ length: 35 }, (_, i) => el(`b${i + 1}`, 10 + i * 45, 10)));
    await r.start([{ op: "showNumbers" }]).promise;
    expect(r.said.at(-1)!.text).toContain("30 b30, and 5 more. Say a number");
    expect(r.said.at(-1)!.text).not.toContain("b31");
  });

  it("\"help\" answers with a short text", async () => {
    const r = rig();
    await r.start([{ op: "help" }]).promise;
    expect(r.state.helps).toBe(1);
    expect(r.said).toHaveLength(1);
    expect(r.said[0]!.text).toContain("show numbers");
    expect(r.said[0]!.text.length).toBeLessThanOrEqual(200);
  });

  it("numbers the elements, then a click-number step clicks one and removes the badges", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("One", 10, 10), el("Two", 200, 10)]);
    await r.start([{ op: "showNumbers" }]).promise;
    expect(r.exec.numbersShown).toBe(true);
    expect(r.badges.at(-1)).toEqual([
      { n: 1, rect: { x: 10, y: 10, w: 40, h: 20 } },
      { n: 2, rect: { x: 200, y: 10, w: 40, h: 20 } },
    ]);
    const { promise } = r.start([{ op: "clickNumber", n: 2, button: "right" }]);
    await r.tick(CUE_MS + 1);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.clicks).toEqual([{ at: { x: 220, y: 20 }, button: "right" }]);
    expect(r.exec.numbersShown).toBe(false);
  });

  it("scrolling or a key press removes them: what they pointed at has moved", async () => {
    for (const step of [{ op: "scroll", direction: "down", amount: "normal" }, { op: "press", keys: "pagedown" }] as Step[]) {
      const r = rig();
      r.helper.elements.set(1, [el("One"), el("Two", 200, 10)]);
      await r.start([{ op: "showNumbers" }]).promise;
      await r.start([step]).promise;
      expect(r.exec.numbersShown, step.op).toBe(false);
      expect(r.badges.at(-1)).toBeNull();
      expect(await r.start([{ op: "clickNumber", n: 2, button: "left" }]).promise).toEqual({ ok: false, reason: "not_found" });
      expect(r.helper.clicks).toEqual([]);
    }
  });

  it("numbers at most 99 things", async () => {
    const r = rig();
    r.helper.elements.set(1, Array.from({ length: 150 }, (_, i) => el(`e${i}`, i, 0)));
    await r.start([{ op: "showNumbers" }]).promise;
    expect(r.badges.at(-1)).toHaveLength(99);
  });

  it("hideNumbers and cancel remove them; a number that is not shown is not_found", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("One")]);
    await r.start([{ op: "showNumbers" }]).promise;
    await r.start([{ op: "hideNumbers" }]).promise;
    expect(r.exec.numbersShown).toBe(false);
    expect(await r.start([{ op: "clickNumber", n: 1, button: "left" }]).promise).toEqual({ ok: false, reason: "not_found" });
    await r.start([{ op: "showNumbers" }]).promise;
    r.exec.cancel("voice");
    expect(r.exec.numbersShown).toBe(false);
    expect(r.badges.at(-1)).toBeNull();
  });

  it("a new showNumbers replaces the old badges, on a named screen", async () => {
    const r = rig();
    r.helper.wins.push(win(2, { x: -1500, y: 100, w: 800, h: 600 }));
    r.helper.elements.set(2, [el("Far", -1400, 150)]);
    await r.start([{ op: "showNumbers", screen: 2 }]).promise;
    expect(r.badges.at(-1)).toEqual([{ n: 1, rect: { x: -1400, y: 150, w: 40, h: 20 } }]);
  });

  it("a numbered click is sent for the window that was numbered", async () => {
    const r = rig();
    r.helper.wins.push(win(2, { x: -1500, y: 100, w: 800, h: 600 }));
    r.helper.elements.set(2, [el("Far", -1400, 150)]);
    await r.start([{ op: "showNumbers", screen: 2 }]).promise;
    const { promise } = r.start([{ op: "clickNumber", n: 1, button: "left" }]);
    await r.tick(CUE_MS + 1);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.clickedIn).toEqual([2]);
  });

  it("the badges go away by themselves after a minute", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("One")]);
    await r.start([{ op: "showNumbers" }]).promise;
    await r.tick(NUMBERS_SHOWN_MS - 1000);
    expect(r.exec.numbersShown).toBe(true);
    await r.tick(2000);
    expect(r.exec.numbersShown).toBe(false);
    expect(r.badges.at(-1)).toBeNull();
    expect(await r.start([{ op: "clickNumber", n: 1, button: "left" }]).promise).toEqual({ ok: false, reason: "not_found" });
  });

  it("switching window, opening an app or moving a window removes the badges: they point at the old place", async () => {
    const steps: Step[] = [{ op: "focus", what: "title 1" }, { op: "open", what: "x" }, { op: "window", action: "maximize" }, { op: "focusScreen", screen: 1 }];
    for (const step of steps) {
      const r = rig();
      r.state.launchWindow = true;
      r.helper.elements.set(1, [el("One")]);
      await r.start([{ op: "showNumbers" }]).promise;
      const { promise } = r.start([step]);
      await r.tick(1000);
      await promise;
      expect(r.exec.numbersShown, step.op).toBe(false);
    }
  });

  it("a risky numbered element still needs confirm", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("Delete all")]);
    await r.start([{ op: "showNumbers" }]).promise;
    const { promise } = r.start([{ op: "clickNumber", n: 1, button: "left" }]);
    await r.tick(100);
    expect(r.exec.awaitingConfirm).toBe(true);
    r.exec.cancel("voice");
    expect(await promise).toEqual({ ok: false, reason: "cancelled" });
    expect(r.helper.clicks).toEqual([]);
  });
});

describe("runs", () => {
  it("waits STEP_SETTLE_MS between steps", async () => {
    const r = rig();
    const { promise, box } = r.start([{ op: "press", keys: "ctrl+a" }, { op: "press", keys: "ctrl+c" }]);
    await r.tick(STEP_SETTLE_MS - 1);
    expect(r.helper.keyed).toHaveLength(1);
    await r.tick(2);
    await promise;
    expect(box.outcome).toEqual({ ok: true });
    expect(r.helper.keyed).toHaveLength(2);
  });

  it("stops a multi-step run when the mouse is moved", async () => {
    const r = rig();
    const { promise } = r.start([{ op: "press", keys: "ctrl+a" }, { op: "press", keys: "ctrl+c" }]);
    await r.tick(100);
    r.helper.pointerAt = { x: 5, y: 5 };
    await r.tick(STEP_SETTLE_MS);
    expect(await promise).toEqual({ ok: false, reason: "mouse" });
    expect(r.helper.keyed).toHaveLength(1);
    expect(r.said.at(-1)?.text).toBe(REFUSALS.mouse);
  });

  it("an AI plan is shown, then waits 1.2 s before the first step", async () => {
    const r = rig();
    r.helper.onWindows = (n) => {
      if (n === 3) r.helper.wins.unshift(win(9, { x: 0, y: 0, w: 800, h: 600 }, { foreground: true }));
    };
    const { promise } = r.start([{ op: "open", what: "youtube" }, { op: "type", text: "lofi" }], "ai");
    await r.tick(PLAN_PREVIEW_MS - 1);
    expect(r.said[0]).toEqual({ text: "Open youtube, Type \"lofi\"", tone: "info" });
    expect(r.state.opened).toEqual([]);
    await r.tick(2);
    expect(r.state.opened).toEqual(["youtube"]);
    await r.tick(5000);
    expect(await promise).toEqual({ ok: true });
  });

  it("cancel during the AI preview runs nothing", async () => {
    const r = rig();
    const { promise } = r.start([{ op: "type", text: "lofi" }], "ai");
    await r.tick(300);
    r.exec.cancel("voice");
    expect(await promise).toEqual({ ok: false, reason: "cancelled" });
    expect(r.helper.typed).toEqual([]);
  });

  it("a grammar plan has no preview", async () => {
    const r = rig();
    await r.start([{ op: "type", text: "a" }]).promise;
    expect(r.helper.typed).toHaveLength(1);
  });

  it("a new run while busy cancels the old one", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("Delete")]);
    const first = r.start([{ op: "click", what: "delete", button: "left" }]);
    await r.tick(100);
    expect(r.exec.busy).toBe(true);
    const second = r.start([{ op: "type", text: "hi" }]);
    expect(await first.promise).toEqual({ ok: false, reason: "cancelled" });
    expect(await second.promise).toEqual({ ok: true });
    expect(r.exec.busy).toBe(false);
    expect(r.exec.awaitingConfirm).toBe(false);
    expect(r.helper.clicks).toEqual([]);
  });

  it("help calls the port", async () => {
    const r = rig();
    await r.start([{ op: "help" }]).promise;
    expect(r.state.helps).toBe(1);
  });

  it("logs step kinds and codes, never names, titles or text", async () => {
    const r = rig();
    r.helper.wins[0]!.title = "SecretTitle";
    r.helper.elements.set(1, [el("SecretButton")]);
    const { promise } = r.start([{ op: "click", what: "secretbutton", button: "left" }, { op: "type", text: "secretwords" }]);
    await r.tick(3000);
    await promise;
    const all = r.logs.join("\n").toLowerCase();
    expect(all).not.toContain("secret");
    expect(all).toContain("control.run");
    expect(all).toContain("\"op\":\"click\"");
  });
});

describe("scrolling", () => {
  it("in voice mode moves to the window centre and turns the wheel", async () => {
    const r = rig();
    await r.start([{ op: "scroll", direction: "down", amount: "normal" }]).promise;
    expect(r.helper.scrolls).toEqual([{ at: { x: 400, y: 300 }, notches: -10 }]);
    await r.start([{ op: "scroll", direction: "up", amount: "lot" }]).promise;
    expect(r.helper.scrolls[1]).toEqual({ at: { x: 400, y: 300 }, notches: 30 });
  });

  it("top and bottom press ctrl+home and ctrl+end", async () => {
    const r = rig();
    await r.start([{ op: "scroll", direction: "up", amount: "top" }]).promise;
    await r.start([{ op: "scroll", direction: "down", amount: "bottom" }]).promise;
    expect(r.helper.keyed.map((k) => k.chord)).toEqual(["ctrl+home", "ctrl+end"]);
  });

});

describe("click here", () => {
  it("in voice mode rings a box around the pointer and clicks there", async () => {
    const r = rig();
    const { promise } = r.start([{ op: "clickHere", button: "right" }]);
    await r.tick(CUE_MS + 1);
    expect(await promise).toEqual({ ok: true });
    expect(r.cues[0]!.rect).toMatchObject({ x: 472, y: 472 });
    expect(r.helper.clicks).toEqual([{ at: { x: 500, y: 500 }, button: "right" }]);
    expect(r.helper.clickedIn).toEqual([1]);
  });

});

describe("window steps", () => {
  it("close, minimize, maximize and restore go to the helper", async () => {
    const r = rig();
    await r.start([{ op: "window", action: "close" }]).promise;
    await r.start([{ op: "window", action: "maximize" }]).promise;
    expect(r.helper.calls).toEqual(["close 1", "maximize 1"]);
  });

  it("move goes to the named screen, or to the next one", async () => {
    const r = rig();
    await r.start([{ op: "window", action: "move", screen: 2 }]).promise;
    await r.start([{ op: "window", action: "move" }]).promise;
    expect(r.helper.moved).toEqual([
      { hwnd: 1, to: SCREEN_2.work },
      { hwnd: 1, to: SCREEN_2.work },
    ]);
  });

  it("snap uses the Windows snap keys", async () => {
    const r = rig();
    await r.start([{ op: "window", action: "snapLeft" }]).promise;
    await r.start([{ op: "window", action: "snapRight" }]).promise;
    expect(r.helper.keyed).toEqual([{ chord: "win+left", hwnd: 1 }, { chord: "win+right", hwnd: 1 }]);
  });
});

describe("Delete into File Explorer waits for confirm, from a plan (follow-up 5.1) and from the owner's own words (security row 7)", () => {
  const EXPLORER_ASK = "Press Delete in File Explorer: this deletes what is selected. Say confirm, or stop";
  const explorer = (r: ReturnType<typeof rig>) => {
    r.helper.wins = [win(1, { x: 0, y: 0, w: 800, h: 600 }, { process: "explorer", title: "Documents", foreground: true })];
  };

  it("asks in fixed words and presses only after 'confirm', for that window", async () => {
    const r = rig();
    explorer(r);
    const { promise } = r.start([{ op: "press", keys: "delete" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + 100);
    expect(r.exec.awaitingConfirm).toBe(true);
    expect(r.said.at(-1)).toEqual({ text: EXPLORER_ASK, tone: "warn" });
    expect(r.helper.keyed).toEqual([]);
    expect(r.exec.confirm()).toBe(true);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "delete", hwnd: 1 }]);
  });

  it("no answer in time, or 'stop', presses nothing", async () => {
    const late = rig();
    explorer(late);
    const timed = late.start([{ op: "press", keys: "delete" }], "ai");
    await late.tick(PLAN_PREVIEW_MS + UNANSWERED_MS + 100);
    expect(await timed.promise).toEqual({ ok: false, reason: "timeout" });
    const stopped = rig();
    explorer(stopped);
    const run = stopped.start([{ op: "press", keys: "delete" }], "ai");
    await stopped.tick(PLAN_PREVIEW_MS + 100);
    stopped.exec.cancel("voice");
    expect(await run.promise).toEqual({ ok: false, reason: "cancelled" });
    expect([...late.helper.keyed, ...stopped.helper.keyed]).toEqual([]);
  });

  it("with no window in front it asks too: Delete would go to whatever has the focus, the desktop's files included", async () => {
    const r = rig();
    r.helper.wins = [win(1, { x: 0, y: 0, w: 800, h: 600 })];
    const { promise } = r.start([{ op: "press", keys: "delete" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + 100);
    expect(r.said.at(-1)).toEqual({ text: "Press Delete with no window in front: it may delete what is selected. Say confirm, or stop", tone: "warn" });
    expect(r.exec.confirm()).toBe(true);
    expect(await promise).toEqual({ ok: true });
  });

  it("the owner's own spoken 'press delete' into File Explorer asks too, in the same words, and presses only after 'confirm' (security row 7)", async () => {
    const r = rig();
    explorer(r);
    const { promise } = r.start([{ op: "press", keys: "delete" }]);
    await r.tick(PLAN_PREVIEW_MS + 100);
    expect(r.exec.awaitingConfirm).toBe(true);
    expect(r.said.at(-1)).toEqual({ text: EXPLORER_ASK, tone: "warn" });
    expect(r.helper.keyed).toEqual([]);
    expect(r.exec.confirm()).toBe(true);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "delete", hwnd: 1 }]);
  });

  it("a spoken delete answered with 'stop', or not answered in time, presses nothing", async () => {
    const late = rig();
    explorer(late);
    const timed = late.start([{ op: "press", keys: "delete" }]);
    await late.tick(PLAN_PREVIEW_MS + UNANSWERED_MS + 100);
    expect(await timed.promise).toEqual({ ok: false, reason: "timeout" });
    const stopped = rig();
    explorer(stopped);
    const run = stopped.start([{ op: "press", keys: "delete" }]);
    await stopped.tick(PLAN_PREVIEW_MS + 100);
    stopped.exec.cancel("voice");
    expect(await run.promise).toEqual({ ok: false, reason: "cancelled" });
    expect([...late.helper.keyed, ...stopped.helper.keyed]).toEqual([]);
  });

  it("a spoken delete with no window in front asks too", async () => {
    const r = rig();
    r.helper.wins = [win(1, { x: 0, y: 0, w: 800, h: 600 })];
    const { promise } = r.start([{ op: "press", keys: "delete" }]);
    await r.tick(PLAN_PREVIEW_MS + 100);
    expect(r.said.at(-1)).toEqual({ text: "Press Delete with no window in front: it may delete what is selected. Say confirm, or stop", tone: "warn" });
    expect(r.helper.keyed).toEqual([]);
    expect(r.exec.confirm()).toBe(true);
    expect(await promise).toEqual({ ok: true });
  });

  it("Delete in a text field, and other keys in File Explorer, do not ask", async () => {
    const inText: FocusReply = { ok: true, name: "Text Editor", cut: false, editable: true, page: false };
    const notepad = rig();
    notepad.helper.focusReply = inText;
    const inNotepad = notepad.start([{ op: "press", keys: "delete" }]);
    await notepad.tick(PLAN_PREVIEW_MS + 100);
    expect(await inNotepad.promise).toEqual({ ok: true });
    expect(notepad.helper.keyed).toEqual([{ chord: "delete", hwnd: 1 }]);
    const aiNotepad = rig();
    aiNotepad.helper.focusReply = inText;
    const aiRun = aiNotepad.start([{ op: "press", keys: "delete" }], "ai");
    await aiNotepad.tick(PLAN_PREVIEW_MS + 100);
    expect(await aiRun.promise).toEqual({ ok: true });
    const enter = rig();
    explorer(enter);
    const other = enter.start([{ op: "press", keys: "backspace" }]);
    await enter.tick(PLAN_PREVIEW_MS + 100);
    expect(await other.promise).toEqual({ ok: true });
    expect(notepad.exec.awaitingConfirm || aiNotepad.exec.awaitingConfirm || enter.exec.awaitingConfirm).toBe(false);
  });
});

describe("Delete paths that stay as they were (review of PR #54)", () => {
  const EXPLORER_ASK = "Press Delete in File Explorer: this deletes what is selected. Say confirm, or stop";
  const NO_WINDOW_ASK = "Press Delete with no window in front: it may delete what is selected. Say confirm, or stop";
  const explorerWin = (process: string) => [win(1, { x: 0, y: 0, w: 800, h: 600 }, { process, title: "Documents", foreground: true })];
  const asked = (r: ReturnType<typeof rig>) => r.said.some((m) => m.text.startsWith("Press Delete"));

  it("the agent's own Delete asks too, unless a text field or editor has it", async () => {
    for (const wins of [explorerWin("explorer"), [win(1, { x: 0, y: 0, w: 800, h: 600 })]]) {
      const r = rig();
      r.helper.wins = wins;
      const run = r.start([{ op: "press", keys: "delete" }], "agent");
      await r.tick(10);
      expect(r.exec.awaitingConfirm).toBe(true);
      expect(r.helper.keyed).toEqual([]);
      r.exec.confirm();
      await r.tick(10);
      expect(await run.promise).toEqual({ ok: true });
      expect(r.helper.keyed).toHaveLength(1);
    }
  });

  it("Delete in a PowerShell window, spoken or from a plan, takes the terminal path: no File Explorer ask", async () => {
    for (const source of ["grammar", "ai"] as const) {
      const r = rig();
      r.helper.wins = [win(3, { x: 0, y: 0, w: 800, h: 600 }, { process: "powershell", title: "Windows PowerShell", foreground: true })];
      const run = r.start([{ op: "press", keys: "delete" }], source);
      await r.tick(PLAN_PREVIEW_MS + 100);
      expect(await run.promise, source).toEqual({ ok: true });
      expect(r.exec.awaitingConfirm, source).toBe(false);
      expect(asked(r), source).toBe(false);
      expect(r.helper.keyed, source).toEqual([{ chord: "delete", hwnd: 3 }]);
    }
  });

  it("File Explorer is found by its process name in any spelling: Explorer.EXE asks like explorer", async () => {
    for (const process of ["Explorer.EXE", "EXPLORER", "explorer.exe"]) {
      const r = rig();
      r.helper.wins = explorerWin(process);
      const { promise } = r.start([{ op: "press", keys: "delete" }]);
      await r.tick(PLAN_PREVIEW_MS + 100);
      expect(r.exec.awaitingConfirm, process).toBe(true);
      expect(r.helper.keyed, process).toEqual([]);
      expect(r.exec.confirm()).toBe(true);
      expect(await promise, process).toEqual({ ok: true });
    }
  });

  it("a confirm counts for one Delete only: the next Delete asks again, and a confirm with nothing waiting does nothing", async () => {
    const r = rig();
    r.helper.wins = explorerWin("explorer");
    const first = r.start([{ op: "press", keys: "delete" }]);
    await r.tick(PLAN_PREVIEW_MS + 100);
    expect(r.exec.confirm()).toBe(true);
    expect(await first.promise).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "delete", hwnd: 1 }]);
    // Nothing is waiting now: the same word again is refused and presses nothing.
    expect(r.exec.awaitingConfirm).toBe(false);
    expect(r.exec.confirm()).toBe(false);
    expect(r.helper.keyed).toHaveLength(1);
    // A second Delete asks afresh and presses nothing until it is confirmed.
    const second = r.start([{ op: "press", keys: "delete" }]);
    await r.tick(PLAN_PREVIEW_MS + 100);
    expect(r.exec.awaitingConfirm).toBe(true);
    expect(r.said.at(-1)).toEqual({ text: EXPLORER_ASK, tone: "warn" });
    expect(r.helper.keyed).toHaveLength(1);
    expect(r.exec.confirm()).toBe(true);
    expect(await second.promise).toEqual({ ok: true });
    expect(r.helper.keyed).toHaveLength(2);
    // With no window in front the ask is the other text, and it is a fresh ask too.
    r.helper.wins = [win(1, { x: 0, y: 0, w: 800, h: 600 })];
    const third = r.start([{ op: "press", keys: "delete" }]);
    await r.tick(PLAN_PREVIEW_MS + 100);
    expect(r.said.at(-1)).toEqual({ text: NO_WINDOW_ASK, tone: "warn" });
    expect(r.helper.keyed).toHaveLength(2);
    expect(r.exec.confirm()).toBe(true);
    expect(await third.promise).toEqual({ ok: true });
  });
});

describe("open brings what it opened to the front (follow-up 6.1: no recent input, Windows keeps it behind)", () => {
  const appears = (r: ReturnType<typeof rig>, extra: Partial<WindowInfo> = {}) => {
    r.helper.onWindows = (n) => {
      if (n === 3) r.helper.wins.push(win(9, { x: 10, y: 10, w: 500, h: 400 }, extra));
    };
  };

  it("a lone open waits for the new window and focuses it, so the next 'close window' closes it, not the old one", async () => {
    const r = rig();
    appears(r);
    const { promise } = r.start([{ op: "open", what: "calculator" }]);
    await r.tick(3000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.calls).toContain("focus 9");
    expect(r.said.at(-1)).toEqual({ text: "Done", tone: "ok" });
    const close = r.start([{ op: "window", action: "close" }]);
    await r.tick(1000);
    expect(await close.promise).toEqual({ ok: true });
    expect(r.helper.calls).toContain("close 9");
    expect(r.helper.calls).not.toContain("close 1");
  });

  it("does not focus a new window that came to the front by itself", async () => {
    const r = rig();
    r.helper.onWindows = (n) => {
      if (n === 3) {
        r.helper.wins[0]!.foreground = false;
        r.helper.wins.push(win(9, { x: 10, y: 10, w: 500, h: 400 }, { foreground: true }));
      }
    };
    const { promise } = r.start([{ op: "open", what: "calculator" }]);
    await r.tick(3000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.calls.filter((c) => c.startsWith("focus"))).toEqual([]);
  });

  it("says so in fixed words when Windows refuses the focus, or no window shows up", async () => {
    const refused = rig();
    appears(refused);
    refused.helper.replies.focus = { ok: false, reason: "blocked" };
    const a = refused.start([{ op: "open", what: "calculator" }]);
    await refused.tick(3000);
    expect(await a.promise).toEqual({ ok: true });
    expect(refused.said.at(-1)).toEqual({ text: "Opened, but it is behind another window", tone: "ok" });
    const none = rig();
    const b = none.start([{ op: "open", what: "calculator" }]);
    await none.tick(OPEN_WINDOW_WAIT_MS + 1000);
    expect(await b.promise).toEqual({ ok: true });
    expect(none.said.at(-1)).toEqual({ text: "Opened, but its window didn't come to the front", tone: "ok" });
  });

  it("'open calculator on screen two' moves the new window there and focuses it", async () => {
    const r = rig();
    appears(r);
    const { promise } = r.start([{ op: "open", what: "calculator", screen: 2 }]);
    await r.tick(3000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.moved.map((m) => m.hwnd)).toEqual([9]);
    expect(r.helper.calls).toContain("focus 9");
  });
});

describe("a planned close of a named window (follow-up 6.2: the planner adds the focus step)", () => {
  it("closes the named window even when another one is in front, and nothing when no window has that name", async () => {
    const r = rig();
    r.helper.wins.push(win(7, { x: 0, y: 0, w: 300, h: 300 }, { process: "ApplicationFrameHost", title: "Calculator" }));
    const run = r.start([{ op: "focus", what: "calculator" }, { op: "window", action: "close" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + STEP_SETTLE_MS + 1000);
    expect(await run.promise).toEqual({ ok: true });
    expect(r.helper.calls.filter((c) => c.startsWith("close"))).toEqual(["close 7"]);
    const none = rig();
    const missing = none.start([{ op: "focus", what: "calculator" }, { op: "window", action: "close" }], "ai");
    await none.tick(PLAN_PREVIEW_MS + 1000);
    expect(await missing.promise).toEqual({ ok: false, reason: "not_found" });
    expect(none.helper.calls.filter((c) => c.startsWith("close"))).toEqual([]);
  });
});

describe("open X when X is already running (item 1, 2026-11-25)", () => {
  const notepadBehind = (r: ReturnType<typeof rig>) => {
    r.state.launchWindow = true;
    r.helper.wins.push(win(7, { x: 50, y: 50, w: 300, h: 200 }, { process: "notepad", title: "notes.txt - Notepad" }));
  };

  it("brings the open window to the front instead of launching, and says so", async () => {
    const r = rig();
    notepadBehind(r);
    const { promise } = r.start([{ op: "open", what: "notepad" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual([]);
    expect(r.helper.calls).toContain("focus 7");
    expect(r.said.at(-1)).toEqual({ text: "It was already open: brought it to the front", tone: "ok" });
  });

  it("the next step goes to that window", async () => {
    const r = rig();
    notepadBehind(r);
    const { promise } = r.start([{ op: "open", what: "notepad" }, { op: "type", text: "hi" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual([]);
    expect(r.helper.typed).toEqual([{ text: "hi", hwnd: 7 }]);
  });

  it("with a screen, moves that window there", async () => {
    const r = rig();
    notepadBehind(r);
    const { promise } = r.start([{ op: "open", what: "notepad", screen: 2 }]);
    await r.tick(OPEN_WINDOW_WAIT_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual([]);
    expect(r.helper.moved).toEqual([{ hwnd: 7, to: SCREEN_2.work }]);
  });

  it("a Store app's window (Calculator in ApplicationFrameHost) matches by its title", async () => {
    const r = rig();
    r.helper.wins.push(win(8, { x: 0, y: 0, w: 300, h: 300 }, { process: "ApplicationFrameHost", title: "Calculator" }));
    const { promise } = r.start([{ op: "open", what: "the calculator app" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual([]);
    expect(r.helper.calls).toContain("focus 8");
  });

  it("already in front: nothing is launched or focused", async () => {
    const r = rig();
    r.helper.wins = [win(7, { x: 0, y: 0, w: 300, h: 200 }, { process: "notepad", title: "a - Notepad", foreground: true })];
    const { promise } = r.start([{ op: "open", what: "notepad" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual([]);
    expect(r.helper.calls.filter((c) => c.startsWith("focus"))).toEqual([]);
  });

  it("a word inside another word is not a match: 'word' launches although a tab is called Passwords", async () => {
    const r = rig();
    r.state.launchWindow = true;
    r.helper.wins[0]!.title = "Passwords - Google Chrome";
    const { promise } = r.start([{ op: "open", what: "word" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual(["word"]);
  });

  it("an administrator window of that app is not focused: it launches as before", async () => {
    const r = rig();
    r.state.launchWindow = true;
    r.helper.wins.push(win(9, { x: 0, y: 0, w: 300, h: 300 }, { process: "powershell", title: "Administrator: Windows PowerShell", elevated: true }));
    const { promise } = r.start([{ op: "open", what: "powershell" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual(["powershell"]);
    expect(r.helper.calls).not.toContain("focus 9");
  });

  it("when Windows refuses the focus, the pill says it is behind another window", async () => {
    const r = rig();
    notepadBehind(r);
    r.helper.replies.focus = { ok: false, reason: "changed" };
    const { promise } = r.start([{ op: "open", what: "notepad" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual([]);
    expect(r.said.at(-1)).toEqual({ text: "It was already open, but it is behind another window", tone: "ok" });
  });

  it("the first of two apps is brought forward too, and the second is launched", async () => {
    const r = rig();
    notepadBehind(r);
    const { promise } = r.start([{ op: "open", what: "notepad" }, { op: "open", what: "discord" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS * 2);
    expect(await promise).toEqual({ ok: true });
    expect(r.state.opened).toEqual(["discord"]);
    expect(r.helper.calls).toContain("focus 7");
  });

  it("the window list failing before a lone open still launches it (as before)", async () => {
    const r = rig();
    let n = 0;
    const real = r.helper.windows.bind(r.helper);
    r.helper.windows = async () => {
      n += 1;
      if (n === 1) throw new Error("boom");
      return real();
    };
    const { promise } = r.start([{ op: "open", what: "notepad" }, { op: "open", what: "discord" }]);
    await r.tick(OPEN_WINDOW_WAIT_MS * 2);
    await promise;
    expect(r.state.opened).toEqual(["notepad", "discord"]);
  });
});

describe("focus picks the window an open of that name would (item 2, 2026-11-25)", () => {
  it("a Notepad behind wins over a browser tab whose title holds the word", async () => {
    const r = rig();
    r.helper.wins = [
      win(1, { x: 0, y: 0, w: 800, h: 600 }, { process: "chrome", title: "notepad tips - Google Chrome", foreground: true }),
      win(7, { x: 0, y: 0, w: 300, h: 200 }, { process: "notepad", title: "a.txt - Notepad" }),
    ];
    const { promise } = r.start([{ op: "focus", what: "notepad" }, { op: "type", text: "hello" }]);
    await r.tick(2000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.typed).toEqual([{ text: "hello", hwnd: 7 }]);
  });

  it("with no whole-word match, a window holding the words is still found (as before)", async () => {
    const r = rig();
    r.helper.wins.push(win(7, { x: 0, y: 0, w: 300, h: 200 }, { process: "Code", title: "main.ts - Visual Studio Code" }));
    const { promise } = r.start([{ op: "focus", what: "visual stud" }]);
    await r.tick(2000);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.calls).toContain("focus 7");
  });
});

describe("focus never takes a browser tab by its title (follow-up 2, item 3)", () => {
  it("'switch to notepad' with only a Chrome tab called 'Notepad Online' finds nothing", async () => {
    const r = rig();
    r.helper.wins = [
      win(1, { x: 0, y: 0, w: 800, h: 600 }, { process: "explorer", title: "Home - File Explorer", foreground: true }),
      win(4, { x: 0, y: 0, w: 800, h: 600 }, { process: "chrome", title: "Notepad Online - Google Chrome" }),
    ];
    expect(await r.start([{ op: "focus", what: "notepad" }]).promise).toEqual({ ok: false, reason: "not_found" });
    expect(r.helper.calls.filter((c) => c.startsWith("focus"))).toEqual([]);
  });

  it("the substring fallback still works on an app's own title, and on a browser's own name", async () => {
    const r = rig();
    r.helper.wins.push(win(7, { x: 0, y: 0, w: 300, h: 200 }, { process: "Code", title: "main.ts - Visual Studio Code" }));
    r.helper.wins.push(win(8, { x: 0, y: 0, w: 300, h: 200 }, { process: "msedge", title: "News - Microsoft Edge" }));
    expect(await r.start([{ op: "focus", what: "visual stud" }]).promise).toEqual({ ok: true });
    expect(r.helper.calls).toContain("focus 7");
    expect(await r.start([{ op: "focus", what: "msed" }]).promise).toEqual({ ok: true });
    expect(r.helper.calls).toContain("focus 8");
  });
});

describe("Enter in a command window waits for confirm, showing the exact line (follow-up 2, item 4)", () => {
  const shell = (r: ReturnType<typeof rig>, process = "powershell") => {
    r.helper.wins = [win(3, { x: 0, y: 0, w: 800, h: 600 }, { process, title: "Windows PowerShell", foreground: true })];
  };
  /** Keys and text in the order the helper got them. */
  const order = (r: ReturnType<typeof rig>): string[] => {
    const seen: string[] = [];
    const type = r.helper.type.bind(r.helper);
    const keys = r.helper.keys.bind(r.helper);
    r.helper.type = (text, hwnd) => (seen.push(`type ${text}`), type(text, hwnd));
    r.helper.keys = (chord, hwnd) => (seen.push(`key ${chord}`), keys(chord, hwnd));
    return seen;
  };
  const ASK = "Run this in PowerShell: dir? Say confirm, or no";
  const UNKNOWN_ASK = "Press Enter in PowerShell: it runs the whole line there, which I can't show. Say confirm, or no";

  it("grammar 'type dir and press enter': Esc empties the line first, then it asks with the line; Enter only after 'confirm'", async () => {
    const r = rig();
    shell(r);
    const seen = order(r);
    const { promise } = r.start([{ op: "type", text: "dir" }, { op: "press", keys: "enter" }]);
    await r.tick(STEP_SETTLE_MS + 10);
    expect(seen).toEqual(["key escape", "type dir"]);
    expect(r.helper.typed).toEqual([{ text: "dir", hwnd: 3 }]);
    expect(r.said.at(-1)).toEqual({ text: ASK, tone: "warn" });
    expect(r.exec.awaitingConfirm).toBe(true);
    r.exec.confirm();
    expect(await promise).toEqual({ ok: true });
    expect(seen).toEqual(["key escape", "type dir", "key enter"]);
  });

  for (const [process, name] of [["pwsh", "PowerShell"], ["cmd", "Command Prompt"]]) {
    it(`an AI plan's Enter in ${process} asks the same way; no answer in time presses nothing`, async () => {
      const r = rig();
      shell(r, process);
      const { promise } = r.start([{ op: "type", text: "dir" }, { op: "press", keys: "enter" }], "ai");
      await r.tick(PLAN_PREVIEW_MS + STEP_SETTLE_MS + 10);
      expect(r.said.at(-1)).toEqual({ text: `Run this in ${name}: dir? Say confirm, or no`, tone: "warn" });
      await r.tick(UNANSWERED_MS + 10);
      expect(await promise).toEqual({ ok: false, reason: "timeout" });
      expect(r.helper.keyed).toEqual([{ chord: "escape", hwnd: 3 }]);
    });
  }

  // Security review of e7f3a84: the line used to start as "" each run, so text already there (the owner's, or an
  // earlier run's "type dir" with no Enter) ran along with what the confirm showed.
  it("text left on the line by an earlier run is not shown as the line: the next run's Enter asks without a line", async () => {
    const r = rig();
    shell(r);
    expect(await r.start([{ op: "type", text: "dir" }]).promise).toEqual({ ok: true });
    const { promise } = r.start([{ op: "press", keys: "enter" }]);
    await r.tick(10);
    expect(r.said.at(-1)).toEqual({ text: UNKNOWN_ASK, tone: "warn" });
    r.exec.confirm();
    expect(await promise).toEqual({ ok: true });
  });

  for (const process of ["WindowsTerminal", "conhost", "OpenConsole", "bash", "wsl", "mintty", "python"]) {
    it(`${process} may host a shell where Esc does not empty the line: no Esc, a plan's Enter is refused`, async () => {
      const r = rig();
      shell(r, process);
      const { promise } = r.start([{ op: "type", text: "dir" }, { op: "press", keys: "enter" }], "ai");
      await r.tick(PLAN_PREVIEW_MS + STEP_SETTLE_MS + 10);
      expect(await promise).toEqual({ ok: false, reason: "terminal_line" });
      expect(r.helper.typed).toEqual([{ text: "dir", hwnd: 3 }]);
      expect(r.helper.keyed).toEqual([]);
    });
  }

  it("in bash the owner's own 'type dir and press enter' asks without a line (what was there before is not known)", async () => {
    const r = rig();
    shell(r, "bash");
    const { promise } = r.start([{ op: "type", text: "dir" }, { op: "press", keys: "enter" }]);
    await r.tick(STEP_SETTLE_MS + 10);
    expect(r.said.at(-1)).toEqual({ text: "Press Enter in Bash: it runs the whole line there, which I can't show. Say confirm, or no", tone: "warn" });
    r.exec.confirm();
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "enter", hwnd: 3 }]);
  });

  it("a plan's own Esc in bash does not make the line known", async () => {
    const r = rig();
    shell(r, "bash");
    const { promise } = r.start([{ op: "press", keys: "escape" }, { op: "type", text: "ls" }, { op: "press", keys: "enter" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + 3 * STEP_SETTLE_MS + 10);
    expect(await promise).toEqual({ ok: false, reason: "terminal_line" });
  });

  it("an AI plan's Enter on a line it did not type is refused", async () => {
    const r = rig();
    shell(r, "cmd");
    const { promise } = r.start([{ op: "press", keys: "enter" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + 10);
    expect(await promise).toEqual({ ok: false, reason: "terminal_line" });
    expect(r.helper.keyed).toEqual([]);
  });

  it("a key between the typing and Enter (Tab completes, Up recalls) makes the line unknown: refused", async () => {
    const r = rig();
    shell(r);
    const { promise } = r.start([{ op: "type", text: "di" }, { op: "press", keys: "tab" }, { op: "press", keys: "enter" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + 3 * STEP_SETTLE_MS + 10);
    expect(await promise).toEqual({ ok: false, reason: "terminal_line" });
    expect(r.helper.keyed).toEqual([{ chord: "escape", hwnd: 3 }, { chord: "tab", hwnd: 3 }]);
  });

  it("typing after a Tab sends no second Esc (it would wipe what the run built) and the line stays unknown", async () => {
    const r = rig();
    shell(r);
    const seen = order(r);
    const { promise } = r.start([{ op: "type", text: "cd Doc" }, { op: "press", keys: "tab" }, { op: "type", text: "x" }, { op: "press", keys: "enter" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + 4 * STEP_SETTLE_MS + 10);
    expect(await promise).toEqual({ ok: false, reason: "terminal_line" });
    expect(seen).toEqual(["key escape", "type cd Doc", "key tab", "type x"]);
  });

  it("a plan's own Esc in PowerShell empties the line: what it types next is the line", async () => {
    const r = rig();
    shell(r);
    const seen = order(r);
    const { promise } = r.start([{ op: "type", text: "di" }, { op: "press", keys: "tab" }, { op: "press", keys: "escape" }, { op: "type", text: "dir" }, { op: "press", keys: "enter" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + 5 * STEP_SETTLE_MS + 10);
    expect(r.said.at(-1)).toEqual({ text: ASK, tone: "warn" });
    r.exec.confirm();
    expect(await promise).toEqual({ ok: true });
    expect(seen).toEqual(["key escape", "type di", "key tab", "key escape", "type dir", "key enter"]);
  });

  it("after a confirmed Enter the line is empty: a second line in the same run is shown on its own", async () => {
    const r = rig();
    shell(r);
    const seen = order(r);
    const { promise } = r.start([{ op: "type", text: "dir" }, { op: "press", keys: "enter" }, { op: "type", text: "cls" }, { op: "press", keys: "enter" }]);
    await r.tick(STEP_SETTLE_MS + 10);
    expect(r.said.at(-1)).toEqual({ text: ASK, tone: "warn" });
    r.exec.confirm();
    await r.tick(2 * STEP_SETTLE_MS + 10);
    expect(r.said.at(-1)).toEqual({ text: "Run this in PowerShell: cls? Say confirm, or no", tone: "warn" });
    r.exec.confirm();
    expect(await promise).toEqual({ ok: true });
    expect(seen).toEqual(["key escape", "type dir", "key enter", "type cls", "key enter"]);
  });

  // Security review of a067bf7: "scroll to the top" sends ctrl+home (it deletes input in PSReadLine) outside
  // terminalKey. Only the run's own typing, Esc and Enter keep the line known: any other step makes it unknown.
  for (const between of [
    { op: "scroll", direction: "up", amount: "top" },
    { op: "scroll", direction: "down", amount: "bottom" },
    { op: "window", action: "maximize" },
    { op: "focus", what: "powershell" },
  ] as Step[]) {
    it(`a ${between.op} step between the typing and Enter makes the line unknown: a plan's Enter is refused`, async () => {
      const r = rig();
      shell(r);
      const { promise } = r.start([{ op: "type", text: "dir" }, between, { op: "press", keys: "enter" }], "ai");
      await r.tick(PLAN_PREVIEW_MS + 3 * STEP_SETTLE_MS + 2000);
      expect(await promise).toEqual({ ok: false, reason: "terminal_line" });
      expect(r.helper.keyed.map((k) => k.chord)).not.toContain("enter");
    });
  }

  it("two typings in a row are one line", async () => {
    const r = rig();
    shell(r);
    const { promise } = r.start([{ op: "type", text: "di" }, { op: "type", text: "r" }, { op: "press", keys: "enter" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + 2 * STEP_SETTLE_MS + 10);
    expect(r.said.at(-1)).toEqual({ text: ASK, tone: "warn" });
    r.exec.confirm();
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "escape", hwnd: 3 }, { chord: "enter", hwnd: 3 }]);
  });

  it("Enter on a line emptied by Esc shows nothing to run: the owner's asks as unknown, a plan's is refused", async () => {
    const r = rig();
    shell(r);
    const own = r.start([{ op: "press", keys: "escape" }, { op: "press", keys: "enter" }]);
    await r.tick(STEP_SETTLE_MS + 10);
    expect(r.said.at(-1)).toEqual({ text: UNKNOWN_ASK, tone: "warn" });
    r.exec.confirm();
    expect(await own.promise).toEqual({ ok: true });
    const plan = r.start([{ op: "press", keys: "escape" }, { op: "press", keys: "enter" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + STEP_SETTLE_MS + 10);
    expect(await plan.promise).toEqual({ ok: false, reason: "terminal_line" });
  });

  it("the owner's own 'press enter' with nothing typed by voice asks, saying the line can't be shown", async () => {
    const r = rig();
    shell(r);
    const { promise } = r.start([{ op: "press", keys: "enter" }]);
    await r.tick(10);
    expect(r.said.at(-1)).toEqual({ text: UNKNOWN_ASK, tone: "warn" });
    r.exec.confirm();
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "enter", hwnd: 3 }]);
  });

  it("a paste into a terminal asks first (a pasted line break runs at once)", async () => {
    const r = rig();
    shell(r);
    const { promise } = r.start([{ op: "press", keys: "ctrl+v" }]);
    await r.tick(10);
    expect(r.said.at(-1)).toEqual({ text: "Press ctrl+v in PowerShell: it may paste, and a pasted line break runs at once. Say confirm, or no", tone: "warn" });
    expect(r.helper.keyed).toEqual([]);
    r.exec.confirm();
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "ctrl+v", hwnd: 3 }]);
  });

  // Security review of e7f3a84: only "ctrl+v" counted as a paste. A key is free in a terminal only from an allowlist.
  for (const chord of ["f5", "ctrl+a", "ctrl+shift+t", "shift+insert", "ctrl+shift+v"]) {
    it(`${chord}, not on the allowlist, asks like a paste (a chord added to KEY_CHORDS later included)`, async () => {
      const r = rig();
      shell(r);
      const { promise } = r.start([{ op: "press", keys: chord as KeyChord }]);
      await r.tick(10);
      expect(r.said.at(-1)).toEqual({ text: `Press ${chord} in PowerShell: it may paste, and a pasted line break runs at once. Say confirm, or no`, tone: "warn" });
      expect(r.helper.keyed).toEqual([]);
      r.exec.confirm();
      expect(await promise).toEqual({ ok: true });
    });
  }

  for (const chord of ["tab", "shift+tab", "escape", "backspace", "delete", "space", "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "ctrl+c"]) {
    it(`${chord} goes to a terminal without asking`, async () => {
      const r = rig();
      shell(r);
      expect(await r.start([{ op: "press", keys: chord as KeyChord }]).promise).toEqual({ ok: true });
      expect(r.helper.keyed).toEqual([{ chord, hwnd: 3 }]);
      expect(r.exec.awaitingConfirm).toBe(false);
    });
  }

  it("a line too long to show whole is never run", async () => {
    const r = rig();
    shell(r);
    const { promise } = r.start([{ op: "type", text: "x".repeat(190) }, { op: "press", keys: "enter" }]);
    await r.tick(STEP_SETTLE_MS + 10);
    expect(await promise).toEqual({ ok: false, reason: "terminal_line" });
    expect(r.helper.keyed).toEqual([{ chord: "escape", hwnd: 3 }]);
  });

  it("outside a terminal nothing changes: no Esc, and Enter in Notepad needs no confirm", async () => {
    const r = rig();
    shell(r, "notepad");
    const { promise } = r.start([{ op: "type", text: "dir" }, { op: "press", keys: "enter" }]);
    await r.tick(STEP_SETTLE_MS + 10);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "enter", hwnd: 3 }]);
  });

  it("the agent's keys and text are not asked or prefixed with Esc: its driver confirms them", async () => {
    const r = rig();
    shell(r);
    expect(await r.exec.run([{ op: "type", text: "dir" }], { source: "agent" })).toEqual({ ok: true });
    expect(await r.exec.run([{ op: "press", keys: "enter" }], { source: "agent" })).toEqual({ ok: true });
    expect(r.helper.keyed).toEqual([{ chord: "enter", hwnd: 3 }]);
  });
});

describe("clicks in a terminal (follow-up 2, item 4)", () => {
  it("a right-click there asks first (it pastes in a classic console), and a click makes the typed line unknown", async () => {
    const r = rig();
    r.helper.wins = [win(3, { x: 0, y: 0, w: 800, h: 600 }, { process: "cmd", title: "cmd", foreground: true })];
    r.helper.elements.set(3, [el("Text area", 100, 100)]);
    const right = r.start([{ op: "click", what: "text area", button: "right" }]);
    await r.tick(10);
    expect(r.said.at(-1)).toEqual({ text: "Right-click in Command Prompt: it may paste, and a pasted line break runs at once. Say confirm, or no", tone: "warn" });
    await r.tick(UNANSWERED_MS + 10);
    expect(await right.promise).toEqual({ ok: false, reason: "timeout" });
    expect(r.helper.clicks).toEqual([]);

    const left = r.start([{ op: "type", text: "dir" }, { op: "click", what: "text area", button: "left" }, { op: "press", keys: "enter" }], "ai");
    await r.tick(PLAN_PREVIEW_MS + 4 * STEP_SETTLE_MS + 2000);
    expect(await left.promise).toEqual({ ok: false, reason: "terminal_line" });
    expect(r.helper.keyed).toEqual([{ chord: "escape", hwnd: 3 }]);
  });
});

describe("no risky thing is pressed without a question that names it", () => {
  const focus = (name: string, editable = false): FocusReply => ({ ok: true, name, cut: false, editable, page: false });
  const question = (r: ReturnType<typeof rig>) => r.said.find((x) => x.tone === "warn")?.text ?? "";

  it("a risky click is asked about by name and app, and waits long enough to be read on a phone", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("Delete account")]);
    const { promise } = r.start([{ op: "click", what: "delete", button: "left" }]);
    await r.tick(ANSWER_WAIT_MS + 1);
    expect(question(r)).toBe("Click “Delete account” in app1. Say confirm to click it, or stop");
    expect(r.exec.awaitingConfirm).toBe(true);
    r.exec.confirm();
    await r.tick(CUE_MS + 10);
    expect(await promise).toEqual({ ok: true });
  });

  it("'click it' on a risky thing under the pointer asks and names it", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("Send", 480, 490)]);
    const { promise } = r.start([{ op: "clickHere", button: "left" }]);
    await r.tick(CUE_MS + 10);
    expect(question(r)).toBe("Click “Send” in app1. Say confirm to click it, or stop");
    expect(r.helper.clicks).toEqual([]);
    r.exec.confirm();
    await r.tick(CUE_MS + 10);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.clicks).toEqual([{ at: { x: 500, y: 500 }, button: "left" }]);
  });

  it("'click it' clicks where and in the window that was asked about, though the pointer moved during the question", async () => {
    const r = rig();
    r.helper.elements.set(1, [el("Send", 480, 490)]);
    const { promise } = r.start([{ op: "clickHere", button: "left" }]);
    await r.tick(CUE_MS + 10);
    r.helper.pointerAt = { x: 20, y: 30 };
    r.exec.confirm();
    await r.tick(CUE_MS + 10);
    expect(await promise).toEqual({ ok: true });
    expect(r.helper.clicks).toEqual([{ at: { x: 500, y: 500 }, button: "left" }]);
    expect(r.helper.clickedIn).toEqual([1]);
  });

  for (const step of [{ op: "clickHere", button: "right" }, { op: "clickNumber", n: 1, button: "right" }] as const) {
    it(`a right-click in a terminal asks first (${step.op})`, async () => {
      const r = rig();
      r.helper.wins = [win(3, { x: 0, y: 0, w: 800, h: 600 }, { process: "cmd", title: "cmd", foreground: true })];
      r.helper.elements.set(3, [el("Text area", 100, 100)]);
      if (step.op === "clickNumber") await r.start([{ op: "showNumbers" }]).promise;
      const { promise } = r.start([step]);
      await r.tick(CUE_MS + 10);
      expect(question(r)).toContain("Right-click in Command Prompt: it may paste");
      expect(r.helper.clicks).toEqual([]);
      r.exec.confirm();
      await r.tick(2 * CUE_MS + 10);
      expect(await promise).toEqual({ ok: true });
      expect(r.helper.clicks).toHaveLength(1);
    });
  }

  it("counts the time it waited on its own question", async () => {
    const r = rig();
    r.helper.focusReply = focus("Delete file");
    const { promise } = r.start([{ op: "press", keys: "enter" }], "agent");
    await r.tick(5000);
    r.exec.confirm();
    await r.tick(10);
    await promise;
    expect(r.exec.askedMs).toBeGreaterThanOrEqual(5000);
  });

  for (const source of ["grammar", "ai", "agent"] as const) {
    it(`Space on a focused risky button asks first (${source})`, async () => {
      const r = rig();
      r.helper.focusReply = focus("Pay now");
      const { promise } = r.start([{ op: "press", keys: "space" }], source);
      await r.tick(PLAN_PREVIEW_MS + 10);
      expect(question(r)).toBe("Press Space on “Pay now” in app1. Say confirm, or stop");
      expect(r.helper.keyed).toEqual([]);
      r.exec.confirm();
      await r.tick(10);
      expect(await promise).toEqual({ ok: true });
      expect(r.helper.keyed).toEqual([{ chord: "space", hwnd: 1 }]);
    });
  }

  it("the key is not pressed when something else has the keyboard after the yes", async () => {
    const r = rig();
    r.helper.focusReply = focus("Delete file");
    const { promise } = r.start([{ op: "press", keys: "enter" }], "agent");
    await r.tick(10);
    r.helper.focusReply = focus("Delete account");
    r.exec.confirm();
    await r.tick(10);
    expect(await promise).toEqual({ ok: false, reason: "focus_moved" });
    expect(r.helper.keyed).toEqual([]);
  });

  it("the agent's Delete asks outside a text field, and not inside one", async () => {
    const r = rig();
    r.helper.focusReply = focus("Re: invoice");
    const asked = r.start([{ op: "press", keys: "delete" }], "agent");
    await r.tick(10);
    expect(question(r)).toContain("Press Delete on “Re: invoice” in app1");
    r.exec.cancel("voice");
    await asked.promise;
    const typing = rig();
    typing.helper.focusReply = focus("Body", true);
    expect(await typing.start([{ op: "press", keys: "delete" }], "agent").promise).toEqual({ ok: true });
  });
});
