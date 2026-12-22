import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ControlHelper,
  controlRequestLine,
  parseElements,
  parseFind,
  parseScanReply,
  parseWindows,
  MAX_ELEMENTS,
  MAX_NAME_CHARS,
  MAX_TEXT_CHARS,
  parseFocus,
} from "../src/core/control/helper";
import { KEY_CHORDS, MAX_TYPE_CHARS } from "../src/core/control/steps";
import { HelperError, parseHelperLineWith, type HelperProcess } from "../src/core/helperClient";
import { type Logger } from "../src/core/log";

class FakeProc implements HelperProcess {
  written: string[] = [];
  killed = false;
  private lineCallback: (line: string) => void = () => {};
  private exitCallbacks: ((code: number | null) => void)[] = [];
  write(line: string): void {
    this.written.push(line);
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
  say(line: string): void {
    this.lineCallback(line);
  }
  exit(code: number | null): void {
    for (const callback of this.exitCallbacks) callback(code);
  }
}

/** Timers that fire only when a test advances them. */
class Timers {
  now = 0;
  private due: { at: number; fn: () => void; live: boolean }[] = [];
  after = (ms: number, fn: () => void): (() => void) => {
    const timer = { at: this.now + ms, fn, live: true };
    this.due.push(timer);
    return () => void (timer.live = false);
  };
  advance(ms: number): void {
    this.now += ms;
    for (const timer of this.due.filter((t) => t.live && t.at <= this.now)) {
      timer.live = false;
      timer.fn();
    }
  }
}

const TIMEOUTS = { timeoutMs: 2000, scanTimeoutMs: 9000, startTimeoutMs: 15_000 };

function setup() {
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const push = (event: string, data: Record<string, unknown> = {}) => void events.push({ event, data });
  const log: Logger = { info: push, warn: push, error: push };
  const timers = new Timers();
  const procs: FakeProc[] = [];
  const exits: (number | null)[] = [];
  const spawn = (): FakeProc => {
    const proc = new FakeProc();
    procs.push(proc);
    return proc;
  };
  const helper = new ControlHelper(spawn, log, { onExit: (code) => exits.push(code) }, timers, TIMEOUTS);
  return { helper, procs, timers, exits, events };
}

async function started() {
  const s = setup();
  const start = s.helper.start();
  s.procs[0]!.say('{"ready":true}');
  await start;
  return { ...s, proc: s.procs[0]! };
}

const RECT = { x: -1930, y: 3, w: 76, h: 90 };
const WINDOW = { hwnd: 197_000, pid: 4321, process: "chrome", title: "New Tab", rect: { x: 0, y: 0, w: 1920, h: 1040 }, minimized: false, maximized: true, elevated: false, foreground: true };
const ELEMENT = { type: "Button", name: "Sign in", rect: RECT, enabled: true, editable: false, password: false };

describe("failure words", () => {
  it("accepts this helper's words and no others", () => {
    expect(parseHelperLineWith('{"id":2,"ok":false,"reason":"password"}', ["password"])).toEqual({ kind: "reply", id: 2, ok: false, reason: "password", error: null });
    expect(parseHelperLineWith('{"id":2,"ok":false,"reason":"password"}', ["elevated"])).toBeNull();
  });
});

describe("parseElements", () => {
  it("reads names, rectangles and flags", () => {
    expect(parseElements([ELEMENT])).toEqual([{ ...ELEMENT, cut: false }]);
    expect(parseElements([])).toEqual([]);
  });

  it.each([
    ["a type that isn't a word", { ...ELEMENT, type: "Button 1" }],
    ["a name that is too long", { ...ELEMENT, name: "x".repeat(MAX_NAME_CHARS + 1) }],
    ["a name that isn't text", { ...ELEMENT, name: 5 }],
    ["no width", { ...ELEMENT, rect: { ...RECT, w: 0 } }],
    ["a fractional coordinate", { ...ELEMENT, rect: { ...RECT, x: 0.5 } }],
    ["a missing rect", { type: "Button", name: "a", enabled: true, editable: false, password: false }],
    ["a flag that isn't a boolean", { ...ELEMENT, editable: "yes" }],
    ["a missing flag", { type: "Button", name: "a", rect: RECT, enabled: true, editable: false }],
  ])("refuses %s", (_what, element) => {
    expect(parseElements([element])).toBeNull();
  });

  it("reads element names up to 200 characters (a long link or video title), while titles stay at 80", () => {
    expect(MAX_NAME_CHARS).toBe(200);
    expect(MAX_TEXT_CHARS).toBe(80);
    const name = "v".repeat(MAX_NAME_CHARS);
    expect(parseElements([{ ...ELEMENT, name }])).toEqual([{ ...ELEMENT, name, cut: false }]);
  });

  it("reads the helper's cut flag, and an element without one was not cut", () => {
    expect(parseElements([{ ...ELEMENT, cut: true }])![0]!.cut).toBe(true);
    expect(parseElements([ELEMENT])![0]!.cut).toBe(false);
    expect(parseElements([{ ...ELEMENT, cut: "yes" }])).toBeNull();
  });

  it("refuses too many elements and a non-list", () => {
    expect(parseElements(Array.from({ length: MAX_ELEMENTS + 1 }, () => ELEMENT))).toBeNull();
    expect(parseElements(Array.from({ length: MAX_ELEMENTS }, () => ELEMENT))).toHaveLength(MAX_ELEMENTS);
    expect(parseElements("elements")).toBeNull();
  });
});

describe("parseWindows and parseScanReply", () => {
  it("reads windows", () => {
    expect(parseWindows([WINDOW])).toEqual([WINDOW]);
  });

  it.each([
    ["a handle of zero", { ...WINDOW, hwnd: 0 }],
    ["a handle past 32 bits", { ...WINDOW, hwnd: 2 ** 33 }],
    ["a negative pid", { ...WINDOW, pid: -1 }],
    ["a title that is too long", { ...WINDOW, title: "t".repeat(MAX_TEXT_CHARS + 1) }],
    ["an empty rect", { ...WINDOW, rect: { x: 0, y: 0, w: 0, h: 0 } }],
    ["a missing flag", { ...WINDOW, elevated: undefined }],
  ])("refuses %s", (_what, window) => {
    expect(parseWindows([window])).toBeNull();
  });

  it("reads a scan reply and refuses a malformed one", () => {
    const body = { window: WINDOW, elements: [ELEMENT], truncated: false, ms: 12 };
    expect(parseScanReply(body)).toEqual({ ...body, elements: [{ ...ELEMENT, cut: false }] });
    expect(parseScanReply({ ...body, truncated: "no" })).toBeNull();
    expect(parseScanReply({ ...body, ms: -1 })).toBeNull();
    expect(parseScanReply({ ...body, window: null })).toBeNull();
  });
});

describe("controlRequestLine", () => {
  it("writes the media keys, and only the four there are (more-tools item 8)", () => {
    expect(controlRequestLine(31, { cmd: "media", key: "play_pause" })).toBe("31 media play_pause");
    expect(controlRequestLine(32, { cmd: "media", key: "next" })).toBe("32 media next");
    expect(controlRequestLine(33, { cmd: "media", key: "previous" })).toBe("33 media previous");
    expect(controlRequestLine(34, { cmd: "media", key: "mute" })).toBe("34 media mute");
    expect(() => controlRequestLine(35, { cmd: "media", key: "volume_up" as never })).toThrow(RangeError);
  });

  it("writes lock and sleep, and nothing else, as power (more-tools item 11)", () => {
    expect(controlRequestLine(36, { cmd: "power", op: "lock" })).toBe("36 power lock");
    expect(controlRequestLine(37, { cmd: "power", op: "sleep" })).toBe("37 power sleep");
    for (const op of ["hibernate", "restart", "shutdown", "logoff"]) expect(() => controlRequestLine(38, { cmd: "power", op: op as never }), op).toThrow(RangeError);
  });

  it("writes the commands the helper reads", () => {
    expect(controlRequestLine(1, { cmd: "wins" })).toBe("1 wins");
    expect(controlRequestLine(2, { cmd: "scan", hwnd: 197_000 })).toBe("2 scan 197000");
    expect(controlRequestLine(3, { cmd: "pos" })).toBe("3 pos");
    expect(controlRequestLine(4, { cmd: "click", at: { x: -1919.6, y: 2.4 }, button: "double", hwnd: 55 })).toBe("4 click -1920 2 double 55");
    expect(controlRequestLine(14, { cmd: "hit", at: { x: 10.4, y: -20 } })).toBe("14 hit 10 -20");
    expect(controlRequestLine(15, { cmd: "find", words: ["english", "essay"] })).toBe("15 find english essay");
    expect(controlRequestLine(5, { cmd: "clickhere", button: "right" })).toBe("5 clickhere right");
    expect(controlRequestLine(6, { cmd: "scroll", at: { x: 10, y: 20 }, notches: -3 })).toBe("6 scroll 10 20 -3");
    expect(controlRequestLine(7, { cmd: "scroll", at: null, notches: 5 })).toBe("7 scroll - 5");
    expect(controlRequestLine(9, { cmd: "keys", chord: "ctrl+shift+t", hwnd: 55 })).toBe("9 keys ctrl+shift+t 55");
    expect(controlRequestLine(10, { cmd: "keys", chord: "enter", hwnd: null })).toBe("10 keys enter -");
    expect(controlRequestLine(11, { cmd: "focus", hwnd: 55 })).toBe("11 focus 55");
    expect(controlRequestLine(12, { cmd: "winop", hwnd: 55, op: "minimize" })).toBe("12 winop 55 minimize");
    expect(controlRequestLine(13, { cmd: "movewin", hwnd: 55, to: { x: -1920, y: 0, w: 1920, h: 1040 } })).toBe("13 movewin 55 -1920 0 1920 1040");
  });

  it("sends text as base64 of its UTF-8, so spaces and accents can't break the line", () => {
    const line = controlRequestLine(8, { cmd: "type", text: "caf\u00e9 au lait", hwnd: 55 });
    const [id, cmd, payload, hwnd, ...rest] = line.split(" ");
    expect([id, cmd, hwnd, rest]).toEqual(["8", "type", "55", []]);
    expect(Buffer.from(payload!, "base64").toString("utf8")).toBe("caf\u00e9 au lait");
  });

  it("writes every allowed chord as is", () => {
    for (const chord of KEY_CHORDS) expect(controlRequestLine(1, { cmd: "keys", chord, hwnd: null })).toBe(`1 keys ${chord} -`);
  });

  it.each([
    ["a chord that isn't allowed", { cmd: "keys", chord: "ctrl+alt+delete", hwnd: null }],
    ["a windows-key chord that isn't snap", { cmd: "keys", chord: "win+r", hwnd: null }],
    ["a chord with an injected second command", { cmd: "keys", chord: "enter 1\n2 keys enter", hwnd: null }],
    ["empty text", { cmd: "type", text: "", hwnd: 1 }],
    ["text over the limit", { cmd: "type", text: "a".repeat(MAX_TYPE_CHARS + 1), hwnd: 1 }],
    ["text with a newline", { cmd: "type", text: "a\nb", hwnd: 1 }],
    ["a handle of zero", { cmd: "focus", hwnd: 0 }],
    ["a fractional handle", { cmd: "focus", hwnd: 1.5 }],
    ["a handle past 32 bits", { cmd: "scan", hwnd: 2 ** 33 }],
    ["an unknown mouse button", { cmd: "clickhere", button: "middle" }],
    ["an unknown window operation", { cmd: "winop", hwnd: 1, op: "destroy" }],
    ["a non-finite coordinate", { cmd: "click", at: { x: Number.NaN, y: 0 }, button: "left", hwnd: 1 }],
    ["a click with no window to land in", { cmd: "click", at: { x: 1, y: 1 }, button: "left", hwnd: 0 }],
    ["a hit test at a non-finite point", { cmd: "hit", at: { x: 0, y: Number.POSITIVE_INFINITY } }],
    ["zero notches", { cmd: "scroll", at: null, notches: 0 }],
    ["too many notches", { cmd: "scroll", at: null, notches: 101 }],
    ["a window with no size", { cmd: "movewin", hwnd: 1, to: { x: 0, y: 0, w: 0, h: 10 } }],
  ])("refuses %s", (_what, req) => {
    expect(() => controlRequestLine(1, req as never)).toThrow(RangeError);
  });

  it("allows the longest text exactly", () => {
    expect(() => controlRequestLine(1, { cmd: "type", text: "a".repeat(MAX_TYPE_CHARS), hwnd: 1 })).not.toThrow();
  });
});

describe("ControlHelper", () => {
  it("starts when the helper says it is ready, and fails to start if it exits first", async () => {
    const ok = await started();
    expect(ok.proc.killed).toBe(false);
    const s = setup();
    const start = s.helper.start();
    s.procs[0]!.exit(1);
    await expect(start).rejects.toMatchObject({ reason: "exited" });
    expect(s.exits).toEqual([]);
  });

  it("gives up starting after the start timeout and kills the helper", async () => {
    const s = setup();
    const start = s.helper.start();
    s.timers.advance(TIMEOUTS.startTimeoutMs);
    await expect(start).rejects.toMatchObject({ reason: "timeout" });
    expect(s.procs[0]!.killed).toBe(true);
  });

  it("lists windows", async () => {
    const { helper, proc } = await started();
    const reply = helper.windows();
    expect(proc.written).toEqual(["1 wins"]);
    proc.say(JSON.stringify({ id: 1, ok: true, windows: [WINDOW] }));
    await expect(reply).resolves.toEqual([WINDOW]);
  });

  it("scans a window", async () => {
    const { helper, proc } = await started();
    const reply = helper.scan(197_000);
    expect(proc.written).toEqual(["1 scan 197000"]);
    const body = { window: WINDOW, elements: [ELEMENT], truncated: true, ms: 40 };
    proc.say(JSON.stringify({ id: 1, ok: true, ...body }));
    await expect(reply).resolves.toEqual({ ...body, elements: [{ ...ELEMENT, cut: false }] });
  });

  it("reads where the pointer is", async () => {
    const { helper, proc } = await started();
    const reply = helper.pointer();
    proc.say('{"id":1,"ok":true,"x":-5,"y":6}');
    await expect(reply).resolves.toEqual({ x: -5, y: 6 });
  });

  it("gives a scan longer than a quick command, and times a quick command out sooner", async () => {
    const { helper, timers } = await started();
    const scan = helper.scan(5);
    const pos = helper.pointer();
    timers.advance(TIMEOUTS.timeoutMs);
    await expect(pos).rejects.toMatchObject({ reason: "timeout" });
    timers.advance(TIMEOUTS.scanTimeoutMs - TIMEOUTS.timeoutMs);
    await expect(scan).rejects.toMatchObject({ reason: "timeout" });
  });

  it("clicks, types, presses keys, scrolls and manages windows", async () => {
    const { helper, proc } = await started();
    const calls = [
      helper.click({ x: 10, y: 20 }, "left", 55),
      helper.clickHere("double"),
      helper.scroll(null, -3),
      helper.type("hi there", 55),
      helper.keys("ctrl+c", 55),
      helper.focus(55),
      helper.windowOp(55, "close"),
      helper.moveWindow(55, { x: 0, y: 0, w: 800, h: 600 }),
    ];
    expect(proc.written).toEqual([
      "1 click 10 20 left 55",
      "2 clickhere double",
      "3 scroll - -3",
      `4 type ${Buffer.from("hi there").toString("base64")} 55`,
      "5 keys ctrl+c 55",
      "6 focus 55",
      "7 winop 55 close",
      "8 movewin 55 0 0 800 600",
    ]);
    for (let id = 1; id <= 8; id++) proc.say(`{"id":${id},"ok":true}`);
    for (const reply of await Promise.all(calls)) expect(reply).toEqual({ ok: true });
  });

  it("hit-tests a point: the window a click would reach and the names there", async () => {
    const { helper, proc } = await started();
    const reply = helper.hit({ x: 10, y: 20 });
    expect(proc.written).toEqual(["1 hit 10 20"]);
    proc.say('{"id":1,"ok":true,"hwnd":197000,"names":["Pay now","Checkout"],"cut":false}');
    await expect(reply).resolves.toEqual({ ok: true, hwnd: 197_000, names: ["Pay now", "Checkout"], cut: false });
  });

  it("a hit-test name may be as long as a scanned one", async () => {
    const { helper, proc } = await started();
    const name = "v".repeat(MAX_NAME_CHARS);
    const reply = helper.hit({ x: 10, y: 20 });
    proc.say(`{"id":1,"ok":true,"hwnd":5,"names":["${name}"],"cut":false}`);
    await expect(reply).resolves.toEqual({ ok: true, hwnd: 5, names: [name], cut: false });
  });

  it("a hit test the helper refuses is a refusal, and a malformed one is an error", async () => {
    const { helper, proc } = await started();
    const refused = helper.hit({ x: 1, y: 1 });
    proc.say('{"id":1,"ok":false,"reason":"elevated"}');
    await expect(refused).resolves.toEqual({ ok: false, reason: "elevated" });
    const bad = [
      '{"id":2,"ok":true,"hwnd":0,"names":[],"cut":false}',
      `{"id":3,"ok":true,"hwnd":5,"names":["${"x".repeat(MAX_NAME_CHARS + 1)}"],"cut":false}`,
      '{"id":4,"ok":true,"hwnd":5,"names":"Pay","cut":false}',
      '{"id":5,"ok":true,"hwnd":5,"names":[],"cut":"no"}',
      `{"id":6,"ok":true,"hwnd":5,"names":[${Array.from({ length: 20 }, () => '"a"').join(",")}],"cut":false}`,
    ];
    for (const line of bad) {
      const reply = helper.hit({ x: 1, y: 1 });
      proc.say(line);
      await expect(reply).rejects.toMatchObject({ reason: "invalid" });
    }
  });

  it.each(["elevated", "blocked", "changed", "password", "gone"] as const)("returns %s as a refusal, not an error", async (reason) => {
    const { helper, proc } = await started();
    const reply = helper.type("hello", 55);
    proc.say(`{"id":1,"ok":false,"reason":"${reason}"}`);
    await expect(reply).resolves.toEqual({ ok: false, reason });
  });

  it("rejects on the helper's own error, keeping only the exception's type name", async () => {
    const { helper, proc } = await started();
    const reply = helper.focus(55);
    proc.say('{"id":1,"ok":false,"reason":"error","error":"ElementNotAvailableException"}');
    await expect(reply).rejects.toMatchObject({ reason: "error", message: "control helper error: ElementNotAvailableException" });
  });

  it("rejects a reply whose body is malformed", async () => {
    const { helper, proc } = await started();
    const reply = helper.scan(55);
    proc.say('{"id":1,"ok":true,"window":"nope","elements":[],"truncated":false,"ms":1}');
    await expect(reply).rejects.toMatchObject({ reason: "invalid" });
  });

  it("rejects an invalid argument without writing anything", async () => {
    const { helper, proc } = await started();
    await expect(helper.keys("ctrl+alt+delete" as never, null)).rejects.toBeInstanceOf(RangeError);
    await expect(helper.type("a\nb", 55)).rejects.toBeInstanceOf(RangeError);
    await expect(helper.focus(0)).rejects.toBeInstanceOf(RangeError);
    expect(proc.written).toEqual([]);
  });

  it("rejects everything pending and reports once when the helper dies", async () => {
    const { helper, proc, exits, events } = await started();
    const a = helper.pointer();
    const b = helper.windows();
    proc.exit(3);
    proc.exit(null);
    await expect(a).rejects.toMatchObject({ reason: "exited" });
    await expect(b).rejects.toMatchObject({ reason: "exited" });
    expect(exits).toEqual([3]);
    expect(events.filter((e) => e.event === "control_helper_exit")).toEqual([{ event: "control_helper_exit", data: { code: 3 } }]);
    await expect(helper.pointer()).rejects.toMatchObject({ reason: "exited" });
  });

  it("stops quietly: pending requests reject as stopped, the helper is killed, no exit is reported", async () => {
    const { helper, proc, exits } = await started();
    const reply = helper.pointer();
    helper.stop();
    proc.exit(1);
    await expect(reply).rejects.toMatchObject({ reason: "stopped" });
    expect(proc.killed).toBe(true);
    expect(exits).toEqual([]);
    await expect(helper.pointer()).rejects.toMatchObject({ reason: "stopped" });
  });

  it("refuses a request before start", async () => {
    const { helper } = setup();
    await expect(helper.pointer()).rejects.toBeInstanceOf(HelperError);
  });

  it("logs a malformed line, and an invalid reply, by length and code only", async () => {
    const { helper, proc, events } = await started();
    const line = "C:\\Users\\someone\\secret.txt";
    proc.say(line);
    expect(events).toContainEqual({ event: "control_helper_line_invalid", data: { chars: line.length } });
    const reply = helper.windows();
    proc.say(JSON.stringify({ id: 1, ok: true, windows: [{ ...WINDOW, title: "Bank - someone@example.com", hwnd: 0 }] }));
    await expect(reply).rejects.toMatchObject({ reason: "invalid" });
    expect(JSON.stringify(events)).not.toContain("someone");
    expect(JSON.stringify(events)).not.toContain("Bank");
  });

  it("never puts what it was asked to type into an error", async () => {
    const { helper, proc } = await started();
    const reply = helper.type("my secret phrase", 55);
    proc.say('{"id":1,"ok":false,"reason":"error","error":"Boom"}');
    await expect(reply).rejects.toSatisfy((err: Error) => !err.message.includes("secret"));
  });
});

describe("resources/control-helper.ps1 (read as text; nothing is run)", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "resources", "control-helper.ps1"), "utf8");

  it("is pure ASCII, as Windows PowerShell reads a script without a BOM in the ANSI code page", () => {
    // eslint-disable-next-line no-control-regex
    expect(script).toMatch(/^[\x09\x0a\x0d\x20-\x7e]*$/);
  });

  it("allows exactly the key chords the launcher allows", () => {
    const block = /AllowedChords = \{([^}]*)\}/.exec(script)?.[1] ?? "";
    const chords = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(chords).toEqual([...KEY_CHORDS]);
  });

  it("refuses text over the launcher's limit", () => {
    expect(script).toContain(`MAX_TYPE_CHARS = ${MAX_TYPE_CHARS};`);
  });

  it("sends input only through the documented calls", () => {
    // No process memory access and no shell-outs.
    for (const forbidden of ["WriteProcessMemory", "VirtualAllocEx", "CreateRemoteThread", "Start-Process", "Invoke-Expression", "keybd_event", "mouse_event"]) {
      expect(script).not.toContain(forbidden);
    }
  });
});

describe("find (files and folders by name)", () => {
  it("sends only 1 to 4 plain lower-case words", () => {
    for (const words of [[], ["a"], ["Essay"], ["es'say"], ["one", "two", "three", "four", "five"], ["x".repeat(31)]]) {
      expect(() => controlRequestLine(1, { cmd: "find", words }), words.join(" ")).toThrow(RangeError);
    }
  });

  it("parses absolute paths with a folder flag, within the caps", () => {
    const pdf = String.raw`C:\a\b.pdf`;
    const dir = String.raw`D:\x`;
    expect(parseFind({ items: [{ path: pdf, folder: false }, { path: dir, folder: true }] })).toEqual({
      ok: true,
      items: [{ path: pdf, folder: false }, { path: dir, folder: true }],
    });
    expect(parseFind({ items: [] })).toEqual({ ok: true, items: [] });
    expect(parseFind({ items: [{ path: dir, folder: "yes" }] })).toBeNull();
    expect(parseFind({ items: [{ path: "x".repeat(401), folder: false }] })).toBeNull();
    expect(parseFind({ items: Array.from({ length: 21 }, () => ({ path: dir, folder: true })) })).toBeNull();
    expect(parseFind({})).toBeNull();
  });
});

describe("what has the keyboard", () => {
  it("is asked for with one bare word, and only a whole reply is taken", () => {
    expect(controlRequestLine(7, { cmd: "focused" })).toBe("7 focused");
    expect(parseFocus({ name: "Delete", cut: false, editable: false, page: false })).toEqual({ ok: true, name: "Delete", cut: false, editable: false, page: false });
    expect(parseFocus({ name: "Delete", cut: false, editable: false })).toBeNull();
    expect(parseFocus({ name: "x".repeat(201), cut: true, editable: false, page: false })).toBeNull();
  });
});
