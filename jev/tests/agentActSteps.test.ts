import { describe, expect, it } from "vitest";
import { actDoneText, actStep, ACT_STEP_TOOLS, AGENT_KEYS, NOT_SENT_YET, refusalForModel } from "../src/core/agent/actSteps";
import { KEY_CHORDS } from "../src/core/control/steps";
import type { WindowInfo } from "../src/core/control/helper";
import { REFUSAL_CODES, REFUSALS } from "../src/core/control/safety";
import type { ScreenInfo } from "../src/core/control/screens";

const rect = (x: number, y: number, w = 800, h = 600) => ({ x, y, w, h });
const win = (over: Partial<WindowInfo>): WindowInfo => ({ hwnd: 1, pid: 10, process: "notepad", title: "notes.txt - Notepad", rect: rect(100, 100), minimized: false, maximized: false, elevated: false, foreground: false, ...over });
const screens: ScreenInfo[] = [
  { number: 1, id: 1, primary: true, bounds: rect(0, 0, 1920, 1080), work: rect(0, 0, 1920, 1040) },
  { number: 2, id: 2, primary: false, bounds: rect(1920, 0, 1920, 1080), work: rect(1920, 0, 1920, 1040) },
];

describe("actStep: a checked call becomes one of the executor's own steps", () => {
  it("covers exactly the seven tools that act through the executor", () => {
    expect([...ACT_STEP_TOOLS].sort()).toEqual(["click", "focus_window", "open", "press_keys", "scroll", "type_text", "window_action"]);
  });

  it("open, with or without a screen", () => {
    expect(actStep("open", { what: "chrome" })).toEqual({ ok: true, step: { op: "open", what: "chrome" } });
    expect(actStep("open", { what: " chrome ", screen: 2 })).toEqual({ ok: true, step: { op: "open", what: "chrome", screen: 2 } });
  });

  it("focus_window and click (left by default)", () => {
    expect(actStep("focus_window", { window: "spotify" })).toEqual({ ok: true, step: { op: "focus", what: "spotify" } });
    expect(actStep("click", { target: "Save" })).toEqual({ ok: true, step: { op: "click", what: "Save", button: "left" } });
    expect(actStep("click", { target: "Save", button: "double" })).toEqual({ ok: true, step: { op: "click", what: "Save", button: "double" } });
  });

  it("type_text keeps the text as given", () => {
    expect(actStep("type_text", { text: "hello there" })).toEqual({ ok: true, step: { op: "type", text: "hello there" } });
  });

  it("press_keys takes the allowlist only, forgiving case and spaces", () => {
    expect(actStep("press_keys", { keys: "ctrl+s" })).toEqual({ ok: true, step: { op: "press", keys: "ctrl+s" } });
    expect(actStep("press_keys", { keys: "Ctrl + S" })).toEqual({ ok: true, step: { op: "press", keys: "ctrl+s" } });
    for (const bad of ["win+r", "alt+f4", "ctrl+alt+delete", "win", "f4", ""]) {
      const r = actStep("press_keys", { keys: bad });
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.reason).toContain("enter");
    }
  });

  it("the agent's keys are the planner's: the full list without Windows-key chords and alt+tab", () => {
    expect([...AGENT_KEYS]).toEqual(KEY_CHORDS.filter((k) => !k.startsWith("win+") && k !== "alt+tab"));
    for (const keys of ["win+left", "win+right", "alt+tab"]) expect(actStep("press_keys", { keys }).ok, keys).toBe(false);
  });

  it("scroll: normal amount by default", () => {
    expect(actStep("scroll", { direction: "down" })).toEqual({ ok: true, step: { op: "scroll", direction: "down", amount: "normal" } });
    expect(actStep("scroll", { direction: "up", amount: "top" })).toEqual({ ok: true, step: { op: "scroll", direction: "up", amount: "top" } });
  });

  it("window_action: never close (that is close_window, which waits for confirm)", () => {
    expect(actStep("window_action", { action: "maximize" })).toEqual({ ok: true, step: { op: "window", action: "maximize" } });
    expect(actStep("window_action", { action: "move", screen: 2 })).toEqual({ ok: true, step: { op: "window", action: "move", screen: 2 } });
    const close = actStep("window_action", { action: "close" });
    expect(close.ok).toBe(false);
    if (!close.ok) expect(close.reason).toContain("close_window");
  });

  it("refuses what the executor's own step rules refuse, in words the model can act on", () => {
    const cases: [Parameters<typeof actStep>[0], Record<string, unknown>][] = [
      ["type_text", { text: "x".repeat(501) }],
      ["type_text", { text: "line one\nline two" }],
      ["type_text", { text: "   " }],
      ["open", { what: "" }],
      ["open", { what: "a".repeat(121) }],
      ["focus_window", { window: "tab\there" }],
      ["click", { target: "" }],
      ["open", { what: "chrome", screen: 0 }],
    ];
    for (const [name, args] of cases) {
      const r = actStep(name, args);
      expect(r.ok, `${name} ${JSON.stringify(args).slice(0, 40)}`).toBe(false);
      if (!r.ok) expect(r.reason.startsWith(name)).toBe(true);
    }
  });

  it("never echoes more than a short piece of the model's text", () => {
    const r = actStep("press_keys", { keys: "z".repeat(500) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).not.toContain("z".repeat(50));
  });
});

describe("refusalForModel: fixed words from the executor's codes, never screen text", () => {
  it("has words for every code, starting with the pill's own sentence", () => {
    for (const code of REFUSAL_CODES) expect(refusalForModel(code).startsWith(REFUSALS[code])).toBe(true);
  });

  it("points the model at the next useful tool where there is one", () => {
    expect(refusalForModel("not_found")).toContain("read_screen");
    expect(refusalForModel("none_open")).toContain("find_apps");
  });

  it("a code outside the list gets a generic line", () => {
    expect(refusalForModel("whatever")).toBe("Something went wrong, so I stopped.");
  });
});

describe("actDoneText: what really happened, read back from the windows after the step", () => {
  const before = [win({ hwnd: 1, foreground: true })];

  it("open names the window now in front", () => {
    const after = [win({ hwnd: 7, process: "chrome", title: "New Tab - Google Chrome", foreground: true }), ...before];
    expect(actDoneText({ op: "open", what: "chrome", screen: 2 }, before, after, screens)).toBe('Opened "chrome" on screen 2. In front now: chrome "New Tab - Google Chrome".');
  });

  it("open by full path names the file and its folder, never the whole path", () => {
    expect(actDoneText({ op: "open", what: "C:\\Users\\a\\Documents\\Lease (demo).txt" }, before, null, screens)).toBe('Opened "Lease (demo).txt (Documents)".');
  });

  it("says so when the front window could not be read back", () => {
    expect(actDoneText({ op: "focus", what: "spotify" }, before, null, screens)).toBe('Switched to "spotify".');
  });

  it("click and press name the action; type says how much went where", () => {
    expect(actDoneText({ op: "click", what: "Save", button: "right" }, before, before, screens)).toBe('Right-clicked "Save". In front now: notepad "notes.txt - Notepad".');
    expect(actDoneText({ op: "press", keys: "ctrl+s" }, before, before, screens)).toBe('Pressed ctrl+s. In front now: notepad "notes.txt - Notepad".');
    expect(actDoneText({ op: "type", text: "hello" }, before, before, screens)).toBe('Typed 5 characters into notepad "notes.txt - Notepad".');
  });

  // Eval 2026-11-29 (t-discord-hi): "hi" typed in Discord's box, then "Sent" with no Enter.
  it("type in a chat or mail window says it is not sent yet", () => {
    const discord = [win({ hwnd: 2, process: "Discord", title: "#general - Discord", foreground: true })];
    expect(actDoneText({ op: "type", text: "hi" }, discord, discord, screens)).toBe(`Typed 2 characters into Discord "#general - Discord". ${NOT_SENT_YET}`);
    expect(NOT_SENT_YET).toMatch(/not sent yet[^.]*press enter/i);
    const gmail = [win({ hwnd: 3, process: "chrome", title: "Inbox - me@gmail.com - Gmail - Google Chrome", foreground: true })];
    expect(actDoneText({ op: "type", text: "hi" }, gmail, gmail, screens)).toContain(NOT_SENT_YET);
    expect(actDoneText({ op: "type", text: "hello" }, before, before, screens)).not.toContain(NOT_SENT_YET);
  });

  it("scroll in plain words", () => {
    expect(actDoneText({ op: "scroll", direction: "down", amount: "little" }, before, before, screens)).toBe("Scrolled down a little.");
    expect(actDoneText({ op: "scroll", direction: "up", amount: "top" }, before, before, screens)).toBe("Scrolled to the top.");
  });

  it("window actions report the window's state afterwards, on which screen", () => {
    const after = [win({ hwnd: 1, foreground: true, maximized: true, rect: rect(1920, 0, 1920, 1040) })];
    expect(actDoneText({ op: "window", action: "move", screen: 2 }, before, after, screens)).toBe('Moved notepad "notes.txt - Notepad". It is now maximized on screen 2.');
    const min = [win({ hwnd: 1, minimized: true })];
    expect(actDoneText({ op: "window", action: "minimize" }, before, min, screens)).toBe('Minimized notepad "notes.txt - Notepad". It is now minimized.');
    expect(actDoneText({ op: "window", action: "restore" }, before, [], screens)).toBe('Restored notepad "notes.txt - Notepad". That window is no longer listed.');
  });

  it("keeps window titles on one line", () => {
    const after = [win({ hwnd: 2, title: "a\nb", foreground: true })];
    expect(actDoneText({ op: "focus", what: "x" }, before, after, screens)).toBe('Switched to "x". In front now: notepad "a b".');
  });
});
