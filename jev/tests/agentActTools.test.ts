import { describe, expect, it } from "vitest";
import { Executor, type Outcome, type RunOptions } from "../src/core/control/executor";
import type { FocusReply, ControlHelperPort, FindReply, HitReply, InputReply, ScanReply, ThemeFacts, ThemeMode, UiElement, VolumeFacts, WindowInfo } from "../src/core/control/helper";
import { REFUSALS } from "../src/core/control/safety";
import type { ScreenInfo } from "../src/core/control/screens";
import type { Step } from "../src/core/control/steps";
import type { Point } from "../src/core/screen/point";
import { HelperError } from "../src/core/helperClient";
import type { Logger } from "../src/core/log";
import { agentActTools, PATH_NOT_LISTED, type AgentActHelper } from "../src/control/agentActTools";

const rect = (x: number, y: number, w = 800, h = 600) => ({ x, y, w, h });
const screens: ScreenInfo[] = [{ number: 1, id: 1, primary: true, bounds: rect(0, 0, 1920, 1080), work: rect(0, 0, 1920, 1040) }];
const win = (over: Partial<WindowInfo>): WindowInfo => ({ hwnd: 1, pid: 10, process: "notepad", title: "notes.txt - Notepad", rect: rect(100, 100), minimized: false, maximized: false, elevated: false, foreground: false, ...over });
const OK: InputReply = { ok: true };
/** The window tools never look at the user's folders. */
const NO_FOLDERS = { desktop: String.raw`C:\none\1`, documents: String.raw`C:\none\2`, downloads: String.raw`C:\none\3`, pictures: String.raw`C:\none\4`, music: String.raw`C:\none\5`, videos: String.raw`C:\none\6` };

/** A desktop for the real executor: windows, elements, and a record of every input sent. */
class FakeDesktop implements ControlHelperPort, AgentActHelper {
  wins: WindowInfo[] = [win({ hwnd: 1, foreground: true })];
  elements: UiElement[] = [];
  inputs: string[] = [];
  typeReply: InputReply = OK;
  volume: VolumeFacts = { level: 30, muted: false };
  brightnessLevel: number | null = null;
  themeNow: ThemeFacts = { apps: "light", system: "light" };
  settings: string[] = [];
  failSettings = false;
  windows = async (): Promise<WindowInfo[]> => this.wins.map((w) => ({ ...w }));
  focused = async (): Promise<FocusReply> => ({ ok: true, name: "OK", cut: false, editable: false, page: false });
  scan = async (hwnd: number): Promise<ScanReply> => ({ window: this.wins.find((w) => w.hwnd === hwnd)!, elements: this.elements, truncated: false, ms: 1 });
  pointer = async (): Promise<Point> => ({ x: 5, y: 5 });
  hit = async (): Promise<HitReply> => ({ ok: true, hwnd: 1, names: this.elements.map((e) => e.name), cut: false });
  find = async (): Promise<FindReply> => ({ ok: true, items: [] });
  click = async (): Promise<InputReply> => (this.inputs.push("click"), OK);
  scroll = async (): Promise<InputReply> => (this.inputs.push("scroll"), OK);
  type = async (text: string): Promise<InputReply> => (this.inputs.push(`type ${text.length}`), this.typeReply);
  keys = async (chord: string): Promise<InputReply> => (this.inputs.push(`keys ${chord}`), OK);
  focus = async (hwnd: number): Promise<InputReply> => {
    this.inputs.push(`focus ${hwnd}`);
    this.wins = this.wins.map((w) => ({ ...w, foreground: w.hwnd === hwnd }));
    return OK;
  };
  windowOp = async (hwnd: number, op: string): Promise<InputReply> => (this.inputs.push(`winop ${op}`), OK);
  moveWindow = async (): Promise<InputReply> => (this.inputs.push("movewin"), OK);
  setVolume = async (level: number | null, mute: boolean | null): Promise<VolumeFacts> => {
    if (this.failSettings) throw new HelperError("timeout", undefined, "control helper");
    this.settings.push(`volume ${level} ${mute}`);
    if (this.volume) this.volume = { level: level ?? this.volume.level, muted: mute ?? this.volume.muted };
    return this.volume;
  };
  brightness = async (level: number | null): Promise<number | null> => {
    this.settings.push(`brightness ${level}`);
    if (this.brightnessLevel !== null && level !== null) this.brightnessLevel = level;
    return this.brightnessLevel;
  };
  theme = async (mode: ThemeMode | null): Promise<ThemeFacts> => {
    this.settings.push(`theme ${mode}`);
    if (mode) this.themeNow = { apps: mode, system: mode };
    return this.themeNow;
  };
}

function logger() {
  const logged: { event: string; data: Record<string, unknown> }[] = [];
  const push = (event: string, data: Record<string, unknown> = {}) => void logged.push({ event, data });
  const log: Logger = { info: push, warn: push, error: push };
  return { log, logged };
}

/** An executor that records what it is asked to run and answers `outcome`. */
function withFakeExecutor(outcome: Outcome = { ok: true }) {
  const desk = new FakeDesktop();
  const ran: { steps: Step[]; opts: RunOptions }[] = [];
  const executor = { run: async (steps: Step[], opts: RunOptions) => (ran.push({ steps, opts }), outcome) };
  const { log, logged } = logger();
  const run = agentActTools({ executor, helper: desk, screens: () => screens, folders: () => NO_FOLDERS, log, nowMs: () => 1000 });
  return { desk, ran, run, runner: run, logged };
}

/** The real executor on the fake desktop; timers fire at once, so a wait for "confirm" times out at once. */
function withRealExecutor() {
  const desk = new FakeDesktop();
  const said: string[] = [];
  const opened: string[] = [];
  const { log, logged } = logger();
  const executor = new Executor({
    helper: desk,
    screens: () => screens,
    open: async (what) => (opened.push(what), { status: "launched", count: 1, inBrowser: false }),
    openFile: async () => ({ status: "failed" }),
    ground: async (target, elements) => {
      const index = elements.findIndex((e) => e.name === target);
      return index >= 0 ? { kind: "one", index, by: "name" } : { kind: "none" };
    },
    ui: { say: (text) => void said.push(text), cue: () => {}, hideCue: () => {}, badges: () => {} },
    showHelp: () => {},
    after: (_ms, fn) => {
      const t = setTimeout(fn, 0);
      return () => clearTimeout(t);
    },
    now: () => 0,
    log,
  });
  const run = agentActTools({ executor, helper: desk, screens: () => screens, folders: () => NO_FOLDERS, log });
  return { desk, run, said, logged, opened };
}

describe("agentActTools: undoable window tools run as the executor's own steps", () => {
  it("translates each tool into one step, run as the agent's", async () => {
    const { ran, run } = withFakeExecutor();
    await run("open", { what: "chrome", screen: 1 });
    await run("focus_window", { window: "spotify" });
    await run("click", { target: "Save" });
    await run("type_text", { text: "hello" });
    await run("press_keys", { keys: "ctrl+s" });
    await run("scroll", { direction: "down", amount: "lot" });
    await run("window_action", { action: "snapLeft" });
    expect(ran.map((r) => r.steps)).toEqual([
      [{ op: "open", what: "chrome", screen: 1 }],
      [{ op: "focus", what: "spotify" }],
      [{ op: "click", what: "Save", button: "left" }],
      [{ op: "type", text: "hello" }],
      [{ op: "press", keys: "ctrl+s" }],
      [{ op: "scroll", direction: "down", amount: "lot" }],
      [{ op: "window", action: "snapLeft" }],
    ]);
    expect(ran.every((r) => r.opts.source === "agent")).toBe(true);
  });

  it("answers what happened, read back from the windows after the step", async () => {
    const { run } = withFakeExecutor();
    expect(await run("press_keys", { keys: "ctrl+s" })).toEqual({ ok: true, text: 'Pressed ctrl+s. In front now: notepad "notes.txt - Notepad".' });
  });

  it("never runs a call whose arguments fail a check, and says why", async () => {
    const { ran, run } = withFakeExecutor();
    const bad: [string, unknown][] = [
      ["open", {}],
      ["open", { what: 5 }],
      ["open", { what: "chrome", extra: 1 }],
      ["type_text", { text: "a\nb" }],
      ["type_text", { text: "x".repeat(501) }],
      ["press_keys", { keys: "win+r" }],
      ["press_keys", { keys: "alt+f4" }],
      ["window_action", { action: "close" }],
      ["click", { target: "" }],
      ["scroll", { direction: "sideways" }],
      ["open", "chrome"],
    ];
    for (const [name, args] of bad) {
      const r = await run(name, args);
      expect(r.ok, `${name} ${JSON.stringify(args)}`).toBe(false);
    }
    expect(ran).toEqual([]);
  });

  it("refuses tools that are not its own", async () => {
    const { ran, run } = withFakeExecutor();
    expect(await run("delete_to_recycle_bin", { path: "C:\\x" })).toEqual({ ok: false, reason: "delete_to_recycle_bin is not an undoable tool." });
    expect(await run("read_file", { path: "C:\\x" })).toEqual({ ok: false, reason: "read_file is not an undoable tool." });
    expect(await run("format_disk", {})).toEqual({ ok: false, reason: "There is no tool by that name." });
    expect(ran).toEqual([]);
  });

  it("turns an executor refusal into fixed words, with a hint", async () => {
    const { run } = withFakeExecutor({ ok: false, reason: "not_found" });
    expect(await run("click", { target: "Save" })).toEqual({ ok: false, reason: `${REFUSALS.not_found}. read_screen shows what can be clicked.` });
  });

  it("logs the tool, the outcome and the time only: never an argument", async () => {
    const { run, logged } = withFakeExecutor();
    await run("type_text", { text: "my secret words" });
    await run("open", { what: "secret app" });
    const all = JSON.stringify(logged);
    expect(all).not.toContain("secret");
    expect(logged.filter((l) => l.event === "agent_act")).toHaveLength(2);
    expect(logged[0]!.data).toEqual({ tool: "type_text", ok: true, ms: 0 });
  });
});

describe("agentActTools: undoable calls can't add up to a command (follow-up fix 1)", () => {
  it("a terminal takes text and keys (its Enter is confirmed by the driver), never a paste (follow-up 2, item 4)", async () => {
    for (const [process, title] of [["powershell", "Windows PowerShell"], ["WindowsTerminal", "PowerShell"], ["cmd", "Command Prompt"]]) {
      const { desk, ran, run } = withFakeExecutor();
      desk.wins = [win({ hwnd: 9, process, title, foreground: true })];
      expect((await run("type_text", { text: "dir" })).ok, process).toBe(true);
      expect((await run("press_keys", { keys: "tab" })).ok, process).toBe(true);
      const pasted = await run("press_keys", { keys: "ctrl+v" });
      expect(!pasted.ok && pasted.reason, process).toContain("not paste");
      expect(ran.map((r) => r.steps[0]!.op), process).toEqual(["type", "press"]);
    }
  });

  it("refuses typing and every key while a Run box, regedit or Task Scheduler is in front", async () => {
    for (const [process, title] of [["explorer", "Run"], ["regedit", "Registry Editor"], ["mmc", "Task Scheduler"]]) {
      const { desk, ran, run } = withFakeExecutor();
      desk.wins = [win({ hwnd: 9, process, title, foreground: true })];
      const typed = await run("type_text", { text: "Remove-Item x" });
      const pressed = await run("press_keys", { keys: "enter" });
      expect(!typed.ok && typed.reason, process).toContain("use run_command");
      expect(!pressed.ok && pressed.reason, process).toContain("use run_command");
      expect(ran, process).toEqual([]);
    }
  });

  it("refuses every click in a command window (a right-click pastes there), but still scrolls", async () => {
    const { desk, ran, run } = withFakeExecutor();
    desk.wins = [win({ hwnd: 9, process: "cmd", title: "Command Prompt", foreground: true })];
    for (const button of ["left", "right", "double"] as const) {
      const r = await run("click", { target: "Edit", button });
      expect(!r.ok && r.reason, button).toContain("not paste or click");
    }
    expect(ran).toEqual([]);
    expect((await run("scroll", { direction: "down" })).ok).toBe(true);
  });

  it("refuses File Explorer's address-bar key, but types a file name there", async () => {
    const { desk, ran, run } = withFakeExecutor();
    desk.wins = [win({ hwnd: 9, process: "explorer", title: "Downloads", foreground: true })];
    expect((await run("press_keys", { keys: "ctrl+l" })).ok).toBe(false);
    expect(ran).toEqual([]);
    expect((await run("type_text", { text: "essay" })).ok).toBe(true);
  });

  it("refuses Delete in File Explorer (a delete around delete_to_recycle_bin's confirm); Backspace there still goes back", async () => {
    const { desk, ran, run } = withFakeExecutor();
    desk.wins = [win({ hwnd: 9, process: "explorer", title: "Downloads", foreground: true })];
    const r = await run("press_keys", { keys: "delete" });
    expect(!r.ok && r.reason).toContain("use delete_to_recycle_bin");
    expect(ran).toEqual([]);
    expect((await run("press_keys", { keys: "backspace" })).ok).toBe(true);
  });

  it("refuses to open a command app", async () => {
    const { ran, run } = withFakeExecutor();
    for (const what of ["powershell", "command prompt", "windows terminal", "regedit", "run box"]) {
      const r = await run("open", { what });
      expect(!r.ok && r.reason, what).toContain("run_command");
    }
    expect(ran).toEqual([]);
  });

  it("refuses typing and keys when the front window can't be read (fails closed)", async () => {
    const { desk, ran, run } = withFakeExecutor();
    desk.windows = async () => {
      throw new Error("helper gone");
    };
    expect((await run("type_text", { text: "hi" })).ok).toBe(false);
    expect((await run("press_keys", { keys: "enter" })).ok).toBe(false);
    expect(ran).toEqual([]);
  });
});

describe("agentActTools: the planner's keys, and the window pin for one request (follow-up fix 2)", () => {
  it("presses only the planner's keys: no Windows-key chords and no alt+tab", async () => {
    const { ran, run } = withFakeExecutor();
    for (const keys of ["win+left", "win+right", "alt+tab"]) expect((await run("press_keys", { keys })).ok, keys).toBe(false);
    expect(ran).toEqual([]);
    expect((await run("window_action", { action: "snapLeft" })).ok).toBe(true);
  });

  it("refuses text, keys, clicks and scrolls once another window has come to the front since its last call", async () => {
    const { desk, ran, run } = withFakeExecutor();
    desk.wins = [win({ hwnd: 1, foreground: true }), win({ hwnd: 2, process: "discord", title: "Discord" })];
    expect((await run("type_text", { text: "first" })).ok).toBe(true);
    // A chat window pops up in front between two calls.
    desk.wins = [win({ hwnd: 2, process: "discord", title: "Discord", foreground: true }), win({ hwnd: 1 })];
    for (const [name, args] of [["type_text", { text: "second" }], ["press_keys", { keys: "enter" }], ["click", { target: "Send" }], ["scroll", { direction: "down" }]] as const) {
      const r = await run(name, args);
      expect(!r.ok && r.reason, name).toBe("The window in front changed since the last step: call focus_window first.");
    }
    expect(ran).toHaveLength(1);
  });

  // Eval 2026-11-29 (a-max-word, a-min-but-chrome): acting on the front window only, the model maximized or minimized
  // the wrong window and looped. A named window is focused first, as its own executor step with every guard.
  it("window_action with a window runs focus_window first, then the action, each as its own step", async () => {
    const { desk, ran, run } = withFakeExecutor();
    desk.wins = [win({ hwnd: 1, foreground: true }), win({ hwnd: 2, process: "winword", title: "Essay - Word" })];
    const r = await run("window_action", { action: "maximize", window: "word" });
    expect(r.ok).toBe(true);
    expect(ran.map((x) => x.steps)).toEqual([[{ op: "focus", what: "word" }], [{ op: "window", action: "maximize" }]]);
    expect(r.ok && r.text).toMatch(/^Switched to "word"\..* Maximized /);
  });

  it("window_action with a window does nothing more when the focus is refused", async () => {
    const { ran, run } = withFakeExecutor({ ok: false, reason: "no_window" });
    const r = await run("window_action", { action: "minimize", window: "word" });
    expect(r.ok).toBe(false);
    expect(ran.map((x) => x.steps)).toEqual([[{ op: "focus", what: "word" }]]);
  });

  it("focus_window, open and window_action set the pin to what is in front after them", async () => {
    const { desk, run } = withFakeExecutor();
    desk.wins = [win({ hwnd: 1, foreground: true })];
    await run("type_text", { text: "a" });
    desk.wins = [win({ hwnd: 3, process: "spotify", title: "Spotify", foreground: true }), win({ hwnd: 1 })];
    expect((await run("focus_window", { window: "spotify" })).ok).toBe(true);
    expect((await run("type_text", { text: "b" })).ok).toBe(true);
    desk.wins = [win({ hwnd: 4, process: "chrome", title: "New Tab", foreground: true }), ...desk.wins.map((w) => ({ ...w, foreground: false }))];
    expect((await run("open", { what: "chrome" })).ok).toBe(true);
    expect((await run("press_keys", { keys: "ctrl+t" })).ok).toBe(true);
  });

  it("a new request starts with no pin", async () => {
    const { desk, run, runner } = withFakeExecutor();
    desk.wins = [win({ hwnd: 1, foreground: true })];
    await run("type_text", { text: "a" });
    desk.wins = [win({ hwnd: 2, process: "word", title: "Essay", foreground: true })];
    expect((await run("type_text", { text: "b" })).ok).toBe(false);
    runner.newRequest();
    expect((await run("type_text", { text: "b" })).ok).toBe(true);
  });

  it("an unreadable window list after a call leaves no pin to trust: focus_window first", async () => {
    const { desk, run } = withFakeExecutor();
    let fail = false;
    const real = desk.windows;
    desk.windows = async () => {
      if (fail) throw new Error("gone");
      return real();
    };
    desk.wins = [win({ hwnd: 1, foreground: true })];
    // The read after this call fails.
    const first = run("scroll", { direction: "down" });
    fail = true;
    await first;
    fail = false;
    expect((await run("scroll", { direction: "down" })).ok).toBe(false);
    expect((await run("focus_window", { window: "notepad" })).ok).toBe(true);
    expect((await run("scroll", { direction: "down" })).ok).toBe(true);
  });
});

describe("agentActTools with the real executor: every guard applies unchanged", () => {
  it("does not focus an admin window", async () => {
    const { desk, run } = withRealExecutor();
    desk.wins.push(win({ hwnd: 2, process: "regedit", title: "Registry Editor", elevated: true }));
    expect(await run("focus_window", { window: "registry" })).toEqual({ ok: false, reason: `${REFUSALS.elevated}.` });
    expect(desk.inputs).toEqual([]);
  });

  it("does not type into a password box (the helper's refusal comes back in fixed words)", async () => {
    const { desk, run } = withRealExecutor();
    desk.typeReply = { ok: false, reason: "password" };
    expect(await run("type_text", { text: "hunter2" })).toEqual({ ok: false, reason: `${REFUSALS.password}.` });
  });

  it("a risky click waits for confirm, and with no confirm nothing is clicked", async () => {
    const { desk, run, said } = withRealExecutor();
    desk.elements = [{ type: "Button", name: "Delete account", rect: rect(10, 10, 40, 20), enabled: true, editable: false, password: false }];
    const r = await run("click", { target: "Delete account" });
    expect(r).toEqual({ ok: false, reason: `${REFUSALS.timeout}. Nobody said confirm: do not try again.` });
    expect(said).toContainEqual(expect.stringMatching(/^Click “Delete account” in .+\. Say confirm to click it, or stop$/));
    expect(desk.inputs).toEqual([]);
  });

  it("a shell coming to the front after the runner's check: text goes in, but its Enter (not confirmed for it) and a paste are refused at the executor's read", async () => {
    const { desk, run } = withRealExecutor();
    let reads = 0;
    const shell = win({ hwnd: 7, pid: 70, process: "powershell", title: "Windows PowerShell", foreground: true });
    desk.windows = async () => {
      reads += 1;
      // The runner's own read sees Notepad; by the executor's read a shell is in front.
      return reads === 1 ? [win({ hwnd: 1, foreground: true })] : [shell, win({ hwnd: 1 })];
    };
    for (const keys of ["enter", "ctrl+v"]) {
      reads = 0;
      const r = await run("press_keys", { keys });
      expect(r.ok, keys).toBe(false);
    }
    expect(desk.inputs).toEqual([]);
    // A fresh runner (the one above is now pinned to the shell): typing into a terminal is allowed.
    const fresh = withRealExecutor();
    let freshReads = 0;
    fresh.desk.windows = async () => (++freshReads === 1 ? [win({ hwnd: 1, foreground: true })] : [shell, win({ hwnd: 1 })]);
    expect((await fresh.run("type_text", { text: "dir" })).ok).toBe(true);
    expect(fresh.desk.inputs).toEqual(["type 3"]);
  });

  it("a console coming to the front after the runner's check gets no click either, refused at the executor's read", async () => {
    const { desk, run } = withRealExecutor();
    let reads = 0;
    const shell = win({ hwnd: 7, pid: 70, process: "conhost", title: "Command Prompt", foreground: true });
    desk.elements = [{ type: "Button", name: "Edit", rect: rect(10, 10, 40, 20), enabled: true, editable: false, password: false }];
    desk.windows = async () => {
      reads += 1;
      return reads === 1 ? [win({ hwnd: 1, foreground: true })] : [shell, win({ hwnd: 1 })];
    };
    desk.hit = async () => ({ ok: true, hwnd: 7, names: ["Edit"], cut: false });
    const r = await run("click", { target: "Edit", button: "right" });
    expect(r.ok).toBe(false);
    expect(desk.inputs).toEqual([]);
  });

  describe("a send goes only to a window checked at the executor's own read (follow-up 4.3)", () => {
    const ENTER = { name: "press_keys", args: { keys: "enter" } };
    const notepad = () => win({ hwnd: 1, foreground: true });
    const discord = (hwnd = 7) => win({ hwnd, pid: 70, process: "Discord", title: "#general - Discord", foreground: true });

    it("a chat window coming to the front after the driver's check gets no Enter, even on the first call (no pin yet)", async () => {
      const { desk, run } = withRealExecutor();
      let reads = 0;
      desk.windows = async () => {
        reads += 1;
        return reads === 1 ? [notepad()] : [discord(), win({ hwnd: 1 })];
      };
      const r = await run(ENTER.name, ENTER.args);
      expect(!r.ok && r.reason).toContain("look again first");
      expect(desk.inputs).toEqual([]);
    });

    it("the window the owner confirmed for this exact call gets it, once", async () => {
      const { desk, run } = withRealExecutor();
      desk.wins = [discord()];
      run.confirmedWindow(ENTER, { hwnd: 7, title: "#general - Discord" });
      expect((await run(ENTER.name, ENTER.args)).ok).toBe(true);
      expect(desk.inputs).toEqual(["keys enter"]);
      // One use: the next Enter there needs its own confirm.
      const again = await run(ENTER.name, ENTER.args);
      expect(!again.ok && again.reason).toContain("look again first");
      expect(desk.inputs).toEqual(["keys enter"]);
    });

    it("a confirm counts only for its window and its call: another chat window, a changed title or another call get nothing", async () => {
      for (const [front, confirmedFor] of [
        [discord(8), ENTER],
        [{ ...discord(), title: "#random - Discord" }, ENTER],
        [discord(), { name: "press_keys", args: { keys: "ctrl+enter" } }],
      ] as const) {
        const { desk, run } = withRealExecutor();
        desk.wins = [front];
        run.confirmedWindow(confirmedFor, { hwnd: 7, title: "#general - Discord" });
        expect((await run(ENTER.name, ENTER.args)).ok).toBe(false);
        expect(desk.inputs).toEqual([]);
      }
    });

    it("a new request forgets the confirmed window", async () => {
      const { desk, run } = withRealExecutor();
      desk.wins = [discord()];
      run.confirmedWindow(ENTER, { hwnd: 7, title: "#general - Discord" });
      run.newRequest();
      expect((await run(ENTER.name, ENTER.args)).ok).toBe(false);
      expect(desk.inputs).toEqual([]);
    });

    it("in a browser, Enter after this request's typing needs the confirmed window; with nothing typed it goes", async () => {
      const chrome = win({ hwnd: 5, pid: 50, process: "chrome", title: "Some forum - Google Chrome", foreground: true });
      const plain = withRealExecutor();
      plain.desk.wins = [chrome];
      expect((await plain.run(ENTER.name, ENTER.args)).ok).toBe(true);
      const typed = withRealExecutor();
      typed.desk.wins = [chrome];
      expect((await typed.run("type_text", { text: "hello" })).ok).toBe(true);
      expect((await typed.run(ENTER.name, ENTER.args)).ok).toBe(false);
      expect(typed.desk.inputs).toEqual(["type 5"]);
    });

    it("in a browser, Enter after this request's paste needs the confirmed window too (security review of 89e2091)", async () => {
      const chrome = win({ hwnd: 5, pid: 50, process: "chrome", title: "Some forum - Google Chrome", foreground: true });
      const pasted = withRealExecutor();
      pasted.desk.wins = [chrome];
      expect((await pasted.run("press_keys", { keys: "ctrl+v" })).ok).toBe(true);
      expect((await pasted.run(ENTER.name, ENTER.args)).ok).toBe(false);
      expect(pasted.desk.inputs).toEqual(["keys ctrl+v"]);
    });

    it("a send-like click in a chat window is refused unless confirmed for that window; confirmed, the executor still asks its own", async () => {
      const send = { name: "click", args: { target: "Send" } };
      const element = { type: "Button", name: "Send", rect: rect(10, 10, 40, 20), enabled: true, editable: false, password: false };
      const bare = withRealExecutor();
      bare.desk.wins = [discord()];
      bare.desk.elements = [element];
      const r = await bare.run(send.name, send.args);
      expect(!r.ok && r.reason).toContain("look again first");
      expect(bare.said.join(" ")).not.toContain("Say confirm to click it");
      const ok = withRealExecutor();
      ok.desk.wins = [discord()];
      ok.desk.elements = [element];
      ok.run.confirmedWindow(send, { hwnd: 7, title: "#general - Discord" });
      await ok.run(send.name, send.args);
      expect(ok.said).toContainEqual(expect.stringMatching(/^Click “Send” in .+\. Say confirm to click it, or stop$/));
    });
  });

  it("an ordinary click goes through and says what was clicked", async () => {
    const { desk, run } = withRealExecutor();
    desk.elements = [{ type: "Button", name: "Bold", rect: rect(10, 10, 40, 20), enabled: true, editable: false, password: false }];
    expect(await run("click", { target: "Bold" })).toEqual({ ok: true, text: 'Clicked "Bold". In front now: notepad "notes.txt - Notepad".' });
    expect(desk.inputs).toEqual(["click"]);
  });

  it("focus brings the window to the front and reads it back", async () => {
    const { desk, run } = withRealExecutor();
    desk.wins.push(win({ hwnd: 3, pid: 30, process: "spotify", title: "Spotify Premium" }));
    expect(await run("focus_window", { window: "spotify" })).toEqual({ ok: true, text: 'Switched to "spotify". In front now: spotify "Spotify Premium".' });
    expect(desk.inputs).toEqual(["focus 3"]);
  });
});

describe("agentActTools settings: volume, brightness, theme, read back after the change", () => {
  it("set_volume sets the level and says the level Windows reports", async () => {
    const { desk, run } = withFakeExecutor();
    expect(await run("set_volume", { level: 45 })).toEqual({ ok: true, text: "Volume is now 45%." });
    expect(await run("set_volume", { mute: true })).toEqual({ ok: true, text: "Volume is now 45%, muted." });
    expect(desk.settings).toEqual(["volume 45 null", "volume null true"]);
  });

  it("set_volume says so when Windows reports something other than asked", async () => {
    const { desk, run } = withFakeExecutor();
    desk.setVolume = async () => ({ level: 50, muted: false });
    expect(await run("set_volume", { level: 45 })).toEqual({ ok: true, text: "Asked for 45%; Windows reports the volume at 50%." });
  });

  it("set_volume needs a level or mute, and refuses with no speakers", async () => {
    const { desk, run } = withFakeExecutor();
    expect(await run("set_volume", {})).toEqual({ ok: false, reason: 'set_volume needs "level" or "mute".' });
    expect(desk.settings).toEqual([]);
    desk.volume = null;
    expect(await run("set_volume", { level: 10 })).toEqual({ ok: false, reason: "There are no speakers or headphones to set." });
  });

  it("set_brightness: a clear answer, not an error, where the screen can't be dimmed from Windows", async () => {
    const { desk, run } = withFakeExecutor();
    expect(await run("set_brightness", { level: 40 })).toEqual({ ok: true, text: "This screen can't be dimmed from Windows (desktop monitors usually can't): its own buttons change it." });
    desk.brightnessLevel = 80;
    expect(await run("set_brightness", { level: 40 })).toEqual({ ok: true, text: "Brightness is now 40%." });
  });

  it("set_theme switches both of Windows' switches and reads them back", async () => {
    const { desk, run } = withFakeExecutor();
    expect(await run("set_theme", { mode: "dark" })).toEqual({ ok: true, text: "Windows is now in dark mode." });
    expect(desk.settings).toEqual(["theme dark"]);
    desk.theme = async () => ({ apps: "dark", system: "light" });
    expect(await run("set_theme", { mode: "dark" })).toEqual({ ok: true, text: "Asked for dark mode; Windows reports apps dark, taskbar and Start light." });
  });

  it("a helper failure is plain words for the model and a code in the log", async () => {
    const { desk, run, logged } = withFakeExecutor();
    desk.failSettings = true;
    expect(await run("set_volume", { level: 10 })).toEqual({ ok: false, reason: "The PC took too long to answer." });
    expect(logged.find((l) => l.event === "agent_act_failed")?.data).toEqual({ tool: "set_volume", error: "timeout" });
  });
});

describe("the agent's open when the app is already running (item 1, 2026-11-25)", () => {
  it("brings that window to the front instead of launching it again", async () => {
    const { desk, run, opened } = withRealExecutor();
    desk.wins = [win({ hwnd: 2, process: "chrome", title: "News - Google Chrome", foreground: true }), win({ hwnd: 1 })];
    const r = await run("open", { what: "notepad" });
    expect(r).toEqual({ ok: true, text: 'Opened "notepad". In front now: notepad "notes.txt - Notepad".' });
    expect(opened).toEqual([]);
    expect(desk.inputs).toEqual(["focus 1"]);
  });
});

describe("open by path: only what find_files or list_folder returned", () => {
  const LEASE = String.raw`C:\Users\a\Documents\Lease (demo).txt`;
  const found = (...paths: string[]) => `${paths.length} found, newest first:\n${paths.join("\n")}`;

  function rig(disk: { kind?: "file" | "folder" | "link" | null; real?: (p: string) => string | null } = {}) {
    const ran: Step[][] = [];
    const executor = { run: async (steps: Step[]) => (ran.push(steps), { ok: true } as Outcome) };
    const run = agentActTools({
      executor,
      helper: new FakeDesktop(),
      screens: () => screens,
      folders: () => NO_FOLDERS,
      log: logger().log,
      pathKind: async () => (disk.kind === undefined ? "file" : disk.kind),
      realPath: async (p) => (disk.real ? disk.real(p) : p),
    });
    return { run, ran };
  }

  it("does not take a path from the line a cut may have halved", async () => {
    const r = rig();
    r.run.listed("find_files", `${found(LEASE, "C:\\Users\\a\\Documents\\hal")}\n… (cut; 40 more characters)`);
    expect(await r.run("open", { what: "C:\\Users\\a\\Documents\\hal" })).toEqual({ ok: false, reason: PATH_NOT_LISTED });
    expect(await r.run("open", { what: LEASE })).toMatchObject({ ok: true });
  });

  it("opens a returned path, letter case aside, marked as a file", async () => {
    const r = rig();
    r.run.listed("find_files", found(LEASE));
    const result = await r.run("open", { what: LEASE.toLowerCase() });
    expect(result).toMatchObject({ ok: true });
    expect(r.ran).toEqual([[{ op: "open", what: LEASE, file: { folder: false } }]]);
    expect(result.ok && result.text).toContain("Lease (demo).txt (Documents)");
    expect(result.ok && result.text).not.toContain("Users");
  });

  it("opens a returned path longer than a name may be", async () => {
    const long = `C:\\Users\\a\\${"x".repeat(190)}.txt`;
    const r = rig();
    r.run.listed("find_files", found(long));
    expect(await r.run("open", { what: long })).toMatchObject({ ok: true });
  });

  it.each([
    LEASE,
    String.raw`C:\x\..\y.txt`,
    "C:/x/y.txt",
    String.raw`C:\a/..\..`,
    "Z:\\",
    String.raw`C:\Users\a\AppData\Roaming\x.txt`,
    String.raw`\\server\share\a.txt`,
  ])("refuses a path nothing returned: %s", async (path) => {
    const r = rig();
    // A path read out of a file's text is not a returned one.
    r.run.listed("read_file", `Open ${path}\n${path}`);
    expect(await r.run("open", { what: path })).toEqual({ ok: false, reason: PATH_NOT_LISTED });
    expect(r.ran).toEqual([]);
  });

  it.each([
    ["gone", { kind: null }],
    ["a link", { kind: "link" as const }],
    ["behind a junction", { real: () => String.raw`D:\elsewhere\Lease (demo).txt` }],
  ])("refuses a returned path that is %s", async (_case, disk) => {
    const r = rig(disk);
    r.run.listed("find_files", found(LEASE));
    expect(await r.run("open", { what: LEASE })).toEqual({ ok: false, reason: PATH_NOT_LISTED });
    expect(r.ran).toEqual([]);
  });

  it("forgets the paths at a new request, and keeps those a follow-up continues", async () => {
    const r = rig();
    r.run.listed("find_files", found(LEASE));
    r.run.newRequest();
    expect(await r.run("open", { what: LEASE })).toEqual({ ok: false, reason: PATH_NOT_LISTED });
    r.run.newRequest([{ name: "find_files", result: found(LEASE) }]);
    expect(await r.run("open", { what: LEASE })).toMatchObject({ ok: true });
  });
});
