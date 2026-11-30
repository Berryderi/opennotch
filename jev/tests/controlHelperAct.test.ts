import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONTROL_FILE_TIMEOUT_MS, ControlHelper, controlRequestLine, type ControlRequest } from "../src/core/control/helper";
import type { HelperProcess } from "../src/core/helperClient";
import type { Logger } from "../src/core/log";

class FakeProc implements HelperProcess {
  written: string[] = [];
  private lineCallback: (line: string) => void = () => {};
  write(line: string): void {
    this.written.push(line);
  }
  onLine(callback: (line: string) => void): void {
    this.lineCallback = callback;
  }
  onExit(): void {}
  kill(): void {}
  say(line: string): void {
    this.lineCallback(line);
  }
}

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
const nolog: Logger = { info: () => {}, warn: () => {}, error: () => {} };

async function started() {
  const timers = new Timers();
  let proc: FakeProc | null = null;
  const helper = new ControlHelper(() => (proc = new FakeProc()), nolog, { onExit: () => {} }, timers, TIMEOUTS);
  const start = helper.start();
  proc!.say('{"ready":true}');
  await start;
  return { helper, proc: proc! as FakeProc, timers };
}

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
const DOC = String.raw`C:\Users\a\Documents\notes.txt`;
const DOC2 = String.raw`C:\Users\a\Documents\old\notes.txt`;

describe("request lines for the settings and file commands", () => {
  it("writes volume, brightness, theme and the elevation question", () => {
    expect(controlRequestLine(1, { cmd: "setvolume", level: 30, mute: null })).toBe("1 setvolume 30 -");
    expect(controlRequestLine(2, { cmd: "setvolume", level: null, mute: true })).toBe("2 setvolume - on");
    expect(controlRequestLine(3, { cmd: "setvolume", level: 0, mute: false })).toBe("3 setvolume 0 off");
    expect(controlRequestLine(4, { cmd: "brightness", level: 55 })).toBe("4 brightness 55");
    expect(controlRequestLine(5, { cmd: "brightness", level: null })).toBe("5 brightness -");
    expect(controlRequestLine(6, { cmd: "theme", mode: "dark" })).toBe("6 theme dark");
    expect(controlRequestLine(7, { cmd: "theme", mode: null })).toBe("7 theme -");
    expect(controlRequestLine(8, { cmd: "elevated" })).toBe("8 elevated");
  });

  it("sends paths as base64, so spaces and other letters stay out of the line protocol", () => {
    const spaced = String.raw`C:\Users\a\Documents\My Notes é.txt`;
    expect(controlRequestLine(9, { cmd: "recycle", path: spaced })).toBe(`9 recycle ${b64(spaced)}`);
    expect(controlRequestLine(10, { cmd: "move", from: DOC, to: DOC2 })).toBe(`10 move ${b64(DOC)} ${b64(DOC2)}`);
  });

  const bad: [string, ControlRequest][] = [
    ["a volume over 100", { cmd: "setvolume", level: 101, mute: null }],
    ["a fractional volume", { cmd: "setvolume", level: 2.5, mute: null }],
    ["a volume change that changes nothing", { cmd: "setvolume", level: null, mute: null }],
    ["a negative brightness", { cmd: "brightness", level: -1 }],
    ["an unknown theme", { cmd: "theme", mode: "blue" as "dark" }],
    ["a relative path", { cmd: "recycle", path: "notes.txt" }],
    ["a network path", { cmd: "recycle", path: String.raw`\\server\share\x.txt` }],
    ["a device path", { cmd: "recycle", path: String.raw`\\?\C:\x.txt` }],
    ["a path with a line break", { cmd: "recycle", path: "C:\\a\nb" }],
    ["a path over 400 characters", { cmd: "recycle", path: `C:\\${"a".repeat(400)}` }],
    ["a bad move target", { cmd: "move", from: DOC, to: "D:" }],
  ];
  for (const [what, req] of bad) {
    it(`refuses ${what} before anything is sent`, () => {
      expect(() => controlRequestLine(1, req)).toThrow(RangeError);
    });
  }
});

describe("ControlHelper settings replies", () => {
  it("setVolume answers the volume read back after the change, or null with no speaker", async () => {
    const { helper, proc } = await started();
    const set = helper.setVolume(30, null);
    expect(proc.written).toEqual(["1 setvolume 30 -"]);
    proc.say('{"id":1,"ok":true,"volume":{"level":30,"muted":false}}');
    expect(await set).toEqual({ level: 30, muted: false });
    const none = helper.setVolume(null, true);
    proc.say('{"id":2,"ok":true,"volume":null}');
    expect(await none).toBeNull();
    const bad = helper.setVolume(10, null);
    proc.say('{"id":3,"ok":true,"volume":{"level":300,"muted":false}}');
    await expect(bad).rejects.toThrow();
  });

  it("brightness answers the level read back, or null where Windows can't set it", async () => {
    const { helper, proc } = await started();
    const set = helper.brightness(40);
    proc.say('{"id":1,"ok":true,"brightness":{"level":40}}');
    expect(await set).toBe(40);
    const none = helper.brightness(null);
    proc.say('{"id":2,"ok":true,"brightness":null}');
    expect(await none).toBeNull();
    const bad = helper.brightness(null);
    proc.say('{"id":3,"ok":true,"brightness":{"level":"high"}}');
    await expect(bad).rejects.toThrow();
  });

  it("theme answers the apps' and Windows' own mode, read back", async () => {
    const { helper, proc } = await started();
    const set = helper.theme("dark");
    proc.say('{"id":1,"ok":true,"theme":{"apps":"dark","system":"dark"}}');
    expect(await set).toEqual({ apps: "dark", system: "dark" });
    const bad = helper.theme(null);
    proc.say('{"id":2,"ok":true,"theme":{"apps":"dim","system":"dark"}}');
    await expect(bad).rejects.toThrow();
  });

  it("elevated answers a boolean only", async () => {
    const { helper, proc } = await started();
    const q = helper.elevated();
    proc.say('{"id":1,"ok":true,"elevated":false}');
    expect(await q).toBe(false);
    const bad = helper.elevated();
    proc.say('{"id":2,"ok":true,"elevated":"no"}');
    await expect(bad).rejects.toThrow();
  });
});

describe("ControlHelper file replies", () => {
  it("recycle and move: done, or a refusal word as a value", async () => {
    const { helper, proc } = await started();
    const done = helper.recycle(DOC);
    proc.say('{"id":1,"ok":true}');
    expect(await done).toEqual({ ok: true });
    let id = 2;
    for (const reason of ["gone", "blocked", "nobin", "toobig", "exists", "otherdrive"]) {
      const r = id % 2 === 0 ? helper.recycle(DOC) : helper.move(DOC, DOC2);
      proc.say(`{"id":${id},"ok":false,"reason":"${reason}"}`);
      expect(await r).toEqual({ ok: false, reason });
      id += 1;
    }
  });

  it("a helper error still rejects", async () => {
    const { helper, proc } = await started();
    const r = helper.move(DOC, DOC2);
    proc.say('{"id":1,"ok":false,"reason":"error","error":"IOException"}');
    await expect(r).rejects.toThrow();
  });

  it("file commands get the long timeout: a big folder takes a while to check", async () => {
    const { helper, timers } = await started();
    let settled = false;
    const r = helper.recycle(DOC).then(
      () => (settled = true),
      () => (settled = true),
    );
    timers.advance(TIMEOUTS.scanTimeoutMs + 1);
    await Promise.resolve();
    expect(settled).toBe(false);
    timers.advance(CONTROL_FILE_TIMEOUT_MS);
    await r;
    expect(settled).toBe(true);
  });
});

describe("resources/control-helper.ps1 settings and file commands (read as text; nothing is run)", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "resources", "control-helper.ps1"), "utf8");

  it("is still pure ASCII", () => {
    // eslint-disable-next-line no-control-regex
    expect(script).toMatch(/^[\x09\x0a\x0d\x20-\x7e]*$/);
  });

  it("sets the theme in the user's own registry only, never machine-wide", () => {
    expect(script).toContain("Registry.CurrentUser.OpenSubKey(PERSONALIZE");
    expect(script).not.toMatch(/Registry\.LocalMachine\.(CreateSubKey|OpenSubKey\([^)]*true)/);
    expect(script).not.toMatch(/LocalMachine[^\n]*SetValue/);
  });

  it("recycles with undo on and a warning before anything would be deleted for good", () => {
    // The flags actually passed, not just declared.
    const flags = /op\.fFlags = ([^;]+);/.exec(script)?.[1] ?? "";
    expect(flags).toMatch(/\bFOF_ALLOWUNDO\b/);
    expect(flags).toMatch(/\bFOF_WANTNUKEWARNING\b/);
    expect(script.match(/op\.fFlags =/g)).toHaveLength(1);
    expect(script).toContain("SHQueryRecycleBin");
    expect(script).toContain("NukeOnDelete");
    expect(script).not.toMatch(/File\.Delete|Directory\.Delete/);
  });

  it("moves without ever replacing what is there", () => {
    expect(script).not.toContain("MOVEFILE_REPLACE_EXISTING");
    expect(script).not.toMatch(/File\.Move\([^)]*true/);
  });
});
