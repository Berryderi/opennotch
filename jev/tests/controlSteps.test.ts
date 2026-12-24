import { describe, expect, it } from "vitest";
import {
  KEY_CHORDS,
  MAX_NUMBER,
  MAX_STEPS,
  MAX_TYPE_CHARS,
  MAX_PATH_CHARS, MAX_WHAT_CHARS,
  describeStep,
  isKeyChord,
  parseSteps,
  type Step,
} from "../src/core/control/steps";

describe("KEY_CHORDS", () => {
  it("is the exact allowlist from the spec, with nothing from the Windows key but snap", () => {
    expect([...KEY_CHORDS]).toEqual([
      "enter", "tab", "escape", "backspace", "delete", "space", "up", "down", "left", "right", "home", "end",
      "pageup", "pagedown", "f5", "f11",
      "ctrl+a", "ctrl+c", "ctrl+v", "ctrl+x", "ctrl+z", "ctrl+y", "ctrl+s", "ctrl+f", "ctrl+t", "ctrl+w", "ctrl+l",
      "ctrl+r", "ctrl+n", "ctrl+p",
      "ctrl+shift+t", "ctrl+tab", "ctrl+shift+tab", "ctrl+home", "ctrl+end", "ctrl+plus", "ctrl+minus",
      "alt+left", "alt+right", "alt+tab", "shift+tab", "win+left", "win+right",
    ]);
    expect(KEY_CHORDS.filter((k) => k.includes("win"))).toEqual(["win+left", "win+right"]);
  });

  it("isKeyChord accepts members only", () => {
    expect(isKeyChord("ctrl+c")).toBe(true);
    expect(isKeyChord("win+r")).toBe(false);
    expect(isKeyChord("ctrl+alt+delete")).toBe(false);
    expect(isKeyChord("Enter")).toBe(false);
    expect(isKeyChord(5)).toBe(false);
    expect(isKeyChord(undefined)).toBe(false);
    expect(isKeyChord("constructor")).toBe(false);
  });
});

describe("parseSteps: accepts every op", () => {
  const all: Step[] = [
    { op: "open", what: "chrome" },
    { op: "open", what: "notepad", screen: 2 },
    { op: "focus", what: "discord" },
    { op: "focusScreen", screen: 1 },
    { op: "click", what: "sign in", button: "left" },
    { op: "clickHere", button: "double" },
    { op: "clickNumber", n: 12, button: "right" },
    { op: "showNumbers" },
    { op: "showNumbers", screen: 3 },
    { op: "hideNumbers" },
    { op: "type", text: "hello world" },
    { op: "press", keys: "ctrl+shift+t" },
    { op: "scroll", direction: "down", amount: "lot" },
    { op: "window", action: "close" },
    { op: "window", action: "move", screen: 2 },
    { op: "help" },
  ];
  for (const step of all) {
    it(`${step.op} ${JSON.stringify(step)}`, () => {
      expect(parseSteps([step])).toEqual([step]);
    });
  }

  it("accepts an empty plan", () => {
    expect(parseSteps([])).toEqual([]);
  });

  it("returns fresh trimmed objects", () => {
    const raw = [{ op: "open", what: "  chrome  " }];
    const out = parseSteps(raw);
    expect(out).toEqual([{ op: "open", what: "chrome" }]);
    expect(out![0]).not.toBe(raw[0]);
  });

  it("treats an undefined optional field as absent", () => {
    expect(parseSteps([{ op: "open", what: "chrome", screen: undefined }])).toEqual([{ op: "open", what: "chrome" }]);
  });
});

describe("parseSteps: rejects", () => {
  const bad: [string, unknown][] = [
    ["not an array", { op: "help" }],
    ["null", null],
    ["a string", "open chrome"],
    ["a null step", [null]],
    ["a step that is an array", [[]]],
    ["a string step", ["help"]],
    ["unknown op", [{ op: "shell", cmd: "calc" }]],
    ["op missing", [{ what: "chrome" }]],
    ["op not a string", [{ op: 5 }]],
    ["prototype-ish op", [{ op: "constructor" }]],
    ["extra field on open", [{ op: "open", what: "chrome", cmd: "x" }]],
    ["extra field on help", [{ op: "help", why: "because" }]],
    ["extra field on hideNumbers", [{ op: "hideNumbers", screen: 1 }]],
    ["open missing what", [{ op: "open" }]],
    ["open what empty", [{ op: "open", what: "" }]],
    ["open what blank", [{ op: "open", what: "   " }]],
    ["open what number", [{ op: "open", what: 5 }]],
    ["open what null", [{ op: "open", what: null }]],
    ["open what too long", [{ op: "open", what: "a".repeat(MAX_WHAT_CHARS + 1) }]],
    ["open what with a newline", [{ op: "open", what: "chrome\ncalc" }]],
    ["screen 0", [{ op: "open", what: "chrome", screen: 0 }]],
    ["screen 10", [{ op: "open", what: "chrome", screen: 10 }]],
    ["screen 1.5", [{ op: "open", what: "chrome", screen: 1.5 }]],
    ["screen as a string", [{ op: "open", what: "chrome", screen: "2" }]],
    ["screen null", [{ op: "open", what: "chrome", screen: null }]],
    ["screen NaN", [{ op: "open", what: "chrome", screen: Number.NaN }]],
    ["focusScreen without screen", [{ op: "focusScreen" }]],
    ["click bad button", [{ op: "click", what: "ok", button: "middle" }]],
    ["click missing button", [{ op: "click", what: "ok" }]],
    ["click missing what", [{ op: "click", button: "left" }]],
    ["clickHere bad button", [{ op: "clickHere", button: "x" }]],
    ["clickNumber 0", [{ op: "clickNumber", n: 0, button: "left" }]],
    ["clickNumber too big", [{ op: "clickNumber", n: MAX_NUMBER + 1, button: "left" }]],
    ["clickNumber fraction", [{ op: "clickNumber", n: 2.5, button: "left" }]],
    ["clickNumber string", [{ op: "clickNumber", n: "3", button: "left" }]],
    ["showNumbers screen 0", [{ op: "showNumbers", screen: 0 }]],
    ["type empty", [{ op: "type", text: "" }]],
    ["type blank", [{ op: "type", text: "  " }]],
    ["type too long", [{ op: "type", text: "a".repeat(MAX_TYPE_CHARS + 1) }]],
    ["type with a newline (that would press Enter)", [{ op: "type", text: "hello\nworld" }]],
    ["type with a tab", [{ op: "type", text: "a\tb" }]],
    ["type not a string", [{ op: "type", text: 12 }]],
    ["press not in allowlist", [{ op: "press", keys: "win+r" }]],
    ["press alt+f4", [{ op: "press", keys: "alt+f4" }]],
    ["press upper case", [{ op: "press", keys: "Ctrl+C" }]],
    ["press missing keys", [{ op: "press" }]],
    ["scroll bad direction", [{ op: "scroll", direction: "left", amount: "lot" }]],
    ["scroll bad amount", [{ op: "scroll", direction: "up", amount: "huge" }]],
    ["scroll missing amount", [{ op: "scroll", direction: "up" }]],
    ["window bad action", [{ op: "window", action: "destroy" }]],
    ["window missing action", [{ op: "window" }]],
    ["window screen 11", [{ op: "window", action: "move", screen: 11 }]],
  ];
  for (const [name, raw] of bad) {
    it(name, () => {
      expect(parseSteps(raw)).toBeNull();
    });
  }

  it("rejects a plan with any invalid step, whole", () => {
    expect(parseSteps([{ op: "open", what: "chrome" }, { op: "shell" }])).toBeNull();
  });
});

describe("parseSteps: limits", () => {
  it("allows exactly MAX_STEPS and no more", () => {
    const step = { op: "help" };
    expect(parseSteps(Array.from({ length: MAX_STEPS }, () => step))).toHaveLength(MAX_STEPS);
    expect(parseSteps(Array.from({ length: MAX_STEPS + 1 }, () => step))).toBeNull();
  });

  it("allows the longest what and text, and the extreme screen and number", () => {
    expect(parseSteps([{ op: "open", what: "a".repeat(MAX_WHAT_CHARS), screen: 9 }])).not.toBeNull();
    expect(parseSteps([{ op: "type", text: "a".repeat(MAX_TYPE_CHARS) }])).not.toBeNull();
    expect(parseSteps([{ op: "clickNumber", n: MAX_NUMBER, button: "left" }])).not.toBeNull();
    expect(parseSteps([{ op: "clickNumber", n: 1, button: "left" }])).not.toBeNull();
  });

  it("measures the limit after trimming", () => {
    expect(parseSteps([{ op: "type", text: ` ${"a".repeat(MAX_TYPE_CHARS)} ` }])).not.toBeNull();
  });
});

describe("describeStep", () => {
  const cases: [Step, string][] = [
    [{ op: "open", what: "chrome", screen: 2 }, "Open chrome on screen 2"],
    [{ op: "open", what: "spotify" }, "Open spotify"],
    [{ op: "focus", what: "discord" }, "Switch to discord"],
    [{ op: "focusScreen", screen: 2 }, "Go to screen 2"],
    [{ op: "click", what: "sign in", button: "left" }, "Click sign in"],
    [{ op: "click", what: "downloads", button: "double" }, "Double click downloads"],
    [{ op: "click", what: "recycle bin", button: "right" }, "Right click recycle bin"],
    [{ op: "clickHere", button: "left" }, "Click here"],
    [{ op: "clickHere", button: "right" }, "Right click here"],
    [{ op: "clickNumber", n: 12, button: "double" }, "Double click 12"],
    [{ op: "showNumbers" }, "Show numbers"],
    [{ op: "showNumbers", screen: 2 }, "Show numbers on screen 2"],
    [{ op: "hideNumbers" }, "Hide numbers"],
    [{ op: "type", text: "hello world" }, 'Type "hello world"'],
    [{ op: "press", keys: "ctrl+c" }, "Press ctrl+c"],
    [{ op: "scroll", direction: "down", amount: "normal" }, "Scroll down"],
    [{ op: "scroll", direction: "up", amount: "lot" }, "Scroll up a lot"],
    [{ op: "scroll", direction: "down", amount: "little" }, "Scroll down a little"],
    [{ op: "scroll", direction: "up", amount: "top" }, "Scroll to the top"],
    [{ op: "scroll", direction: "down", amount: "bottom" }, "Scroll to the bottom"],
    [{ op: "window", action: "close" }, "Close window"],
    [{ op: "window", action: "minimize" }, "Minimize window"],
    [{ op: "window", action: "maximize" }, "Maximize window"],
    [{ op: "window", action: "restore" }, "Restore window"],
    [{ op: "window", action: "move", screen: 2 }, "Move window to screen 2"],
    [{ op: "window", action: "snapLeft" }, "Snap window left"],
    [{ op: "window", action: "snapRight" }, "Snap window right"],
    [{ op: "help" }, "Show help"],
  ];
  for (const [step, line] of cases) {
    it(line, () => {
      expect(describeStep(step)).toBe(line);
    });
  }

  it("shortens long names and text for the pill", () => {
    const long = "word ".repeat(60).trim();
    expect(describeStep({ op: "type", text: long }).length).toBeLessThan(60);
    expect(describeStep({ op: "click", what: long, button: "left" }).length).toBeLessThan(60);
  });
});

describe("parseSteps: a full path to open", () => {
  const long = "C:\\Users\\a\\OneDrive\\Documents\\" + "a".repeat(MAX_WHAT_CHARS) + ".txt";

  it("may be longer than a name, up to Windows' path length", () => {
    expect(parseSteps([{ op: "open", what: long }])).toEqual([{ op: "open", what: long }]);
    expect(parseSteps([{ op: "open", what: "C:\\" + "a".repeat(MAX_PATH_CHARS) }])).toBeNull();
    expect(parseSteps([{ op: "focus", what: long }])).toBeNull();
  });
});
