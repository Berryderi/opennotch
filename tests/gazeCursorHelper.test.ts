import { describe, expect, it } from "vitest";
import {
  CursorHelper,
  HelperError,
  MAX_ITEMS,
  parseHelperLine,
  parseItems,
  parsePointerReply,
  requestLine,
  type HelperProcess,
} from "../src/core/gaze/cursorHelper";
import { nullLogger, type Logger } from "../src/core/log";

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

const TIMEOUT = 2000;
const START_TIMEOUT = 15_000;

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
  const helper = new CursorHelper(spawn, log, { onExit: (code) => exits.push(code) }, timers, TIMEOUT, START_TIMEOUT);
  return { helper, procs, timers, exits, events };
}

async function started() {
  const s = setup();
  const start = s.helper.start();
  s.procs[0]!.say('{"ready":true}');
  await start;
  return { ...s, proc: s.procs[0]! };
}

describe("parseHelperLine", () => {
  it("reads ready, replies and failures", () => {
    expect(parseHelperLine('{"ready":true}')).toEqual({ kind: "ready" });
    expect(parseHelperLine('{"id":7,"ok":true,"moved":true,"x":1,"y":2}')).toEqual({ kind: "reply", id: 7, ok: true, body: { id: 7, ok: true, moved: true, x: 1, y: 2 } });
    expect(parseHelperLine('{"id":7,"ok":false,"reason":"error","error":"ElementNotAvailableException"}')).toEqual({ kind: "reply", id: 7, ok: false, reason: "error", error: "ElementNotAvailableException" });
  });

  it("keeps a failure but drops error text that isn't a plain type name", () => {
    expect(parseHelperLine('{"id":7,"ok":false,"reason":"error","error":"C:\\\\Users\\\\a b"}')).toEqual({ kind: "reply", id: 7, ok: false, reason: "error", error: null });
  });

  it.each(["nope", "[]", '{"id":0,"ok":true}', '{"id":-1,"ok":true}', '{"id":1.5,"ok":true}', '{"id":1}', '{"id":1,"ok":false,"reason":"why"}'])("refuses %s", (line) => {
    expect(parseHelperLine(line)).toBeNull();
  });
});

describe("parseItems and parsePointerReply", () => {
  it("reads control types and rectangles, negative coordinates included", () => {
    expect(parseItems([{ t: "ListItem", x: -1930, y: 3, w: 76, h: 90 }])).toEqual([{ type: "ListItem", rect: { x: -1930, y: 3, w: 76, h: 90 } }]);
    expect(parseItems([])).toEqual([]);
  });

  it.each([
    ["a type that isn't a word", [{ t: "Button 1", x: 0, y: 0, w: 1, h: 1 }]],
    ["no width", [{ t: "Button", x: 0, y: 0, w: 0, h: 1 }]],
    ["a fractional coordinate", [{ t: "Button", x: 0.5, y: 0, w: 1, h: 1 }]],
    ["too many items", Array.from({ length: MAX_ITEMS + 1 }, () => ({ t: "Button", x: 0, y: 0, w: 1, h: 1 }))],
    ["not a list", "items"],
  ])("refuses %s", (_what, raw) => {
    expect(parseItems(raw)).toBeNull();
  });

  it("reads where the pointer is", () => {
    expect(parsePointerReply({ moved: false, x: -5, y: 6 })).toEqual({ moved: false, at: { x: -5, y: 6 } });
    expect(parsePointerReply({ x: -5, y: 6 })).toBeNull();
  });
});

describe("requestLine", () => {
  it("writes whole physical pixels, negatives included", () => {
    expect(requestLine(3, { cmd: "near", at: { x: -1919.6, y: 2.4 }, r: 76 })).toBe("3 near -1920 2 76");
    expect(requestLine(4, { cmd: "move", to: { x: 10.5, y: -0.4 }, expect: { x: 1, y: 2 } })).toBe("4 move 11 0 1 2");
    expect(requestLine(5, { cmd: "move", to: { x: 10, y: 20 }, expect: null })).toBe("5 move 10 20 -");
    expect(requestLine(6, { cmd: "pos" })).toBe("6 pos");
    expect(requestLine(7, { cmd: "act", action: { kind: "right" } })).toBe("7 act right");
    expect(requestLine(8, { cmd: "act", action: { kind: "scroll", notches: -10 } })).toBe("8 act scroll -10");
  });

  it("refuses numbers that aren't coordinates or notch counts", () => {
    expect(() => requestLine(1, { cmd: "near", at: { x: Number.POSITIVE_INFINITY, y: 0 }, r: 76 })).toThrow(RangeError);
    expect(() => requestLine(1, { cmd: "act", action: { kind: "scroll", notches: 1.5 } })).toThrow(RangeError);
    expect(() => requestLine(1, { cmd: "act", action: { kind: "scroll", notches: 101 } })).toThrow(RangeError);
  });
});

describe("CursorHelper", () => {
  it("starts when the helper says it is ready", async () => {
    const { proc } = await started();
    expect(proc.killed).toBe(false);
  });

  it("fails to start if the helper exits first, and reports no exit", async () => {
    const s = setup();
    const start = s.helper.start();
    s.procs[0]!.exit(1);
    await expect(start).rejects.toMatchObject({ reason: "exited" });
    expect(s.exits).toEqual([]);
  });

  it("gives up starting after the start timeout and kills the helper", async () => {
    const s = setup();
    const start = s.helper.start();
    s.timers.advance(START_TIMEOUT);
    await expect(start).rejects.toMatchObject({ reason: "timeout" });
    expect(s.procs[0]!.killed).toBe(true);
  });

  it("fails to start when spawning throws", async () => {
    const helper = new CursorHelper(() => { throw new Error("ENOENT"); }, nullLogger, { onExit: () => {} }, new Timers(), TIMEOUT, START_TIMEOUT);
    await expect(helper.start()).rejects.toMatchObject({ reason: "exited" });
  });

  it("looks up clickables near a point", async () => {
    const { helper, proc } = await started();
    const reply = helper.near({ x: -1920.4, y: 3 }, 76);
    expect(proc.written).toEqual(["1 near -1920 3 76"]);
    proc.say('{"id":1,"ok":true,"items":[{"t":"Button","x":-1930,"y":0,"w":24,"h":24}],"ms":12}');
    await expect(reply).resolves.toEqual({ items: [{ type: "Button", rect: { x: -1930, y: 0, w: 24, h: 24 } }], ms: 12 });
  });

  it("moves the pointer only from where it expects it, says where the pointer is, and matches replies by id", async () => {
    const { helper, proc } = await started();
    const refused = helper.move({ x: 10, y: 20 }, { x: 1, y: 2 });
    const first = helper.move({ x: 10, y: 20 }, null);
    const where = helper.pos();
    expect(proc.written).toEqual(["1 move 10 20 1 2", "2 move 10 20 -", "3 pos"]);
    proc.say('{"id":3,"ok":true,"moved":false,"x":5,"y":6}');
    proc.say('{"id":1,"ok":true,"moved":false,"x":5,"y":6}');
    proc.say('{"id":2,"ok":true,"moved":true,"x":10,"y":20}');
    await expect(refused).resolves.toEqual({ moved: false, at: { x: 5, y: 6 } });
    await expect(first).resolves.toEqual({ moved: true, at: { x: 10, y: 20 } });
    await expect(where).resolves.toEqual({ moved: false, at: { x: 5, y: 6 } });
  });

  it("clicks and scrolls, and treats an admin window or blocked input as a refusal, not an error", async () => {
    const { helper, proc } = await started();
    const click = helper.act({ kind: "click" });
    const scroll = helper.act({ kind: "scroll", notches: -10 });
    const admin = helper.act({ kind: "double" });
    const locked = helper.act({ kind: "right" });
    expect(proc.written).toEqual(["1 act click", "2 act scroll -10", "3 act double", "4 act right"]);
    proc.say('{"id":1,"ok":true}');
    proc.say('{"id":2,"ok":true}');
    proc.say('{"id":3,"ok":false,"reason":"elevated"}');
    proc.say('{"id":4,"ok":false,"reason":"blocked"}');
    await expect(click).resolves.toEqual({ ok: true });
    await expect(scroll).resolves.toEqual({ ok: true });
    await expect(admin).resolves.toEqual({ ok: false, reason: "elevated" });
    await expect(locked).resolves.toEqual({ ok: false, reason: "blocked" });
  });

  it("rejects on the helper's own error, keeping only the exception's type name", async () => {
    const { helper, proc } = await started();
    const reply = helper.near({ x: 0, y: 0 }, 76);
    proc.say('{"id":1,"ok":false,"reason":"error","error":"ElementNotAvailableException"}');
    await expect(reply).rejects.toMatchObject({ reason: "error", message: "pointer helper error: ElementNotAvailableException" });
  });

  it("rejects a reply whose body is malformed", async () => {
    const { helper, proc } = await started();
    const reply = helper.near({ x: 0, y: 0 }, 76);
    proc.say('{"id":1,"ok":true,"items":"nope","ms":1}');
    await expect(reply).rejects.toMatchObject({ reason: "invalid" });
  });

  it("times out a request and ignores its late reply", async () => {
    const { helper, proc, timers } = await started();
    const reply = helper.pos();
    timers.advance(TIMEOUT);
    await expect(reply).rejects.toMatchObject({ reason: "timeout" });
    expect(() => proc.say('{"id":1,"ok":true,"moved":false,"x":1,"y":1}')).not.toThrow();
  });

  it("rejects everything pending and reports once when the helper dies", async () => {
    const { helper, proc, exits, events } = await started();
    const a = helper.pos();
    const b = helper.near({ x: 0, y: 0 }, 76);
    proc.exit(3);
    proc.exit(null);
    await expect(a).rejects.toMatchObject({ reason: "exited" });
    await expect(b).rejects.toMatchObject({ reason: "exited" });
    expect(exits).toEqual([3]);
    expect(events.filter((e) => e.event === "gaze_helper_exit")).toEqual([{ event: "gaze_helper_exit", data: { code: 3 } }]);
    await expect(helper.pos()).rejects.toMatchObject({ reason: "exited" });
  });

  it("stops quietly: pending requests reject as stopped, the helper is killed, no exit is reported", async () => {
    const { helper, proc, exits } = await started();
    const reply = helper.pos();
    helper.stop();
    proc.exit(1);
    await expect(reply).rejects.toMatchObject({ reason: "stopped" });
    expect(proc.killed).toBe(true);
    expect(exits).toEqual([]);
    await expect(helper.pos()).rejects.toMatchObject({ reason: "stopped" });
  });

  it("logs a malformed line by its length only", async () => {
    const { proc, events } = await started();
    const line = "C:\\Users\\someone\\secret.txt";
    proc.say(line);
    expect(events).toContainEqual({ event: "gaze_helper_line_invalid", data: { chars: line.length } });
    expect(JSON.stringify(events)).not.toContain("someone");
  });

  it("refuses a request before start", async () => {
    const { helper } = setup();
    await expect(helper.pos()).rejects.toBeInstanceOf(HelperError);
  });

  it("rejects a non-finite coordinate without writing anything", async () => {
    const { helper, proc } = await started();
    await expect(helper.near({ x: Number.NaN, y: 0 }, 76)).rejects.toBeInstanceOf(RangeError);
    expect(proc.written).toEqual([]);
  });
});
