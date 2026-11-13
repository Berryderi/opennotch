import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ControlHelper, CONTROL_HELPER_START_TIMEOUT_MS, CONTROL_SCAN_TIMEOUT_MS, MAX_ELEMENTS, MAX_NAME_CHARS, type WindowInfo } from "../src/core/control/helper";
import type { HelperProcess } from "../src/core/helperClient";
import { nullLogger } from "../src/core/log";
import { spawnHelperProcess } from "../src/gaze/helperProcess";

const SCRIPT = path.join(__dirname, "..", "resources", "control-helper.ps1");
const QUICK_TIMEOUT_MS = 10_000;
const timers = {
  after: (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

// This runs the real script, but only commands that read, or that the helper refuses before it could send any
// input: an unknown chord, a handle that is no window, bad text. It never moves the pointer, clicks, types or
// presses a key, and it prints nothing it read (no titles, process names or element names).
describe.skipIf(process.platform !== "win32")("resources/control-helper.ps1 on this PC (reads only, never sends input)", () => {
  let proc: HelperProcess;
  let helper: ControlHelper;
  const lines: string[] = [];

  beforeAll(async () => {
    const spawn = (): HelperProcess => {
      proc = spawnHelperProcess(SCRIPT, process.pid, nullLogger, "C:\\Users\\nobody", "control_helper");
      proc.onLine((line) => lines.push(line));
      return proc;
    };
    helper = new ControlHelper(spawn, nullLogger, { onExit: () => {} }, timers, {
      timeoutMs: QUICK_TIMEOUT_MS,
      scanTimeoutMs: CONTROL_SCAN_TIMEOUT_MS,
      startTimeoutMs: CONTROL_HELPER_START_TIMEOUT_MS,
    });
    await helper.start();
  }, CONTROL_HELPER_START_TIMEOUT_MS + 5000);

  afterAll(() => helper.stop());

  /** Sends a raw line and returns the helper's reply line for it. */
  async function raw(id: number, rest: string): Promise<string> {
    const before = lines.length;
    proc.write(`${id} ${rest}`);
    await vi.waitFor(() => expect(lines.slice(before).some((l) => l.startsWith(`{"id":${id},`))).toBe(true), { timeout: QUICK_TIMEOUT_MS });
    return lines.slice(before).find((l) => l.startsWith(`{"id":${id},`)) as string;
  }

  it("says where the pointer is, in whole pixels", async () => {
    const at = await helper.pointer();
    expect(Number.isInteger(at.x) && Number.isInteger(at.y)).toBe(true);
  });

  let windows: WindowInfo[] = [];
  it("lists windows with valid shapes, front to back, without the launcher's own", async () => {
    windows = await helper.windows();
    expect(windows.length).toBeLessThanOrEqual(100);
    for (const w of windows) {
      expect(w.hwnd).toBeGreaterThan(0);
      expect(w.pid).not.toBe(process.pid);
      expect(w.title.length).toBeGreaterThan(0);
      expect(w.rect.w).toBeGreaterThan(0);
      expect(w.rect.h).toBeGreaterThan(0);
    }
    expect(windows.filter((w) => w.foreground).length).toBeLessThanOrEqual(1);
  });

  it("escapes every string to ASCII", async () => {
    const line = await raw(900_001, "wins");
    // eslint-disable-next-line no-control-regex
    expect(line).toMatch(/^[\x20-\x7e]*$/);
  });

  it("scans a window: valid elements in reading order, within the caps", async () => {
    const target = windows.find((w) => w.foreground && !w.elevated) ?? windows.find((w) => !w.elevated && !w.minimized);
    if (!target) return; // a PC with no ordinary window open: nothing to scan
    const reply = await helper.scan(target.hwnd);
    expect(reply.window.hwnd).toBe(target.hwnd);
    expect(reply.elements.length).toBeLessThanOrEqual(MAX_ELEMENTS);
    expect(reply.ms).toBeGreaterThanOrEqual(0);
    for (const e of reply.elements) {
      expect(e.type).toMatch(/^[A-Za-z]+$/);
      expect(e.name.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
      // An unnamed element is only kept when it takes text.
      if (e.name.trim() === "") expect(e.editable).toBe(true);
    }
    for (let k = 1; k < reply.elements.length; k++) {
      const p = reply.elements[k - 1]!.rect;
      const q = reply.elements[k]!.rect;
      expect(p.y < q.y || (p.y === q.y && p.x <= q.x)).toBe(true);
    }
  }, CONTROL_SCAN_TIMEOUT_MS + 5000);

  it("answers 'gone' for a handle that is no window, before any input", async () => {
    expect(await raw(900_002, "scan 1")).toBe('{"id":900002,"ok":false,"reason":"gone"}');
    expect(await raw(900_003, "focus 1")).toBe('{"id":900003,"ok":false,"reason":"gone"}');
    expect(await raw(900_004, "keys enter 1")).toBe('{"id":900004,"ok":false,"reason":"gone"}');
    expect(await raw(900_005, `type ${Buffer.from("x").toString("base64")} 1`)).toBe('{"id":900005,"ok":false,"reason":"gone"}');
    expect(await raw(900_006, "winop 1 close")).toBe('{"id":900006,"ok":false,"reason":"gone"}');
    expect(await raw(900_007, "movewin 1 0 0 100 100")).toBe('{"id":900007,"ok":false,"reason":"gone"}');
    expect(await raw(900_008, "click 0 0 left 1")).toBe('{"id":900008,"ok":false,"reason":"gone"}');
    expect(await raw(900_009, "click 0 0 left")).toBe('{"id":900009,"ok":false,"reason":"bad"}');
  });

  it("hit-tests the point under the pointer without touching it: a window and a few short names, or a refusal", async () => {
    const at = await helper.pointer();
    const hit = await helper.hit(at);
    if (hit.ok) {
      expect(hit.hwnd).toBeGreaterThan(0);
      expect(hit.names.length).toBeLessThanOrEqual(8);
      for (const name of hit.names) expect(name.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
    } else {
      expect(["elevated", "blocked", "gone"]).toContain(hit.reason);
    }
    expect(await helper.pointer()).toEqual(at);
  }, CONTROL_SCAN_TIMEOUT_MS + 5000);

  it("searches the file index by name: a word no file has gives an empty list (prints nothing it found)", async () => {
    const found = await helper.find(["zqxjvkwplm"]);
    expect(found).toEqual({ ok: true, items: [] });
  });

  it("answers 'bad' to a chord outside the allowlist, bad text and unknown commands, sending nothing", async () => {
    expect(await raw(900_010, "keys ctrl+alt+delete -")).toBe('{"id":900010,"ok":false,"reason":"bad"}');
    expect(await raw(900_011, "keys win+r -")).toBe('{"id":900011,"ok":false,"reason":"bad"}');
    expect(await raw(900_012, "type !!!notbase64 1")).toBe('{"id":900012,"ok":false,"reason":"bad"}');
    expect(await raw(900_013, `type ${Buffer.from("a".repeat(501)).toString("base64")} 1`)).toBe('{"id":900013,"ok":false,"reason":"bad"}');
    expect(await raw(900_014, `type ${Buffer.from("a\nb").toString("base64")} 1`)).toBe('{"id":900014,"ok":false,"reason":"bad"}');
    expect(await raw(900_015, "dance")).toBe('{"id":900015,"ok":false,"reason":"bad"}');
    expect(await raw(900_016, "clickhere middle")).toBe('{"id":900016,"ok":false,"reason":"bad"}');
    expect(await raw(900_017, "scroll - 0")).toBe('{"id":900017,"ok":false,"reason":"bad"}');
    expect(await raw(900_018, "movewin 1 0 0 0 100")).toBe('{"id":900018,"ok":false,"reason":"bad"}');
    expect(await raw(900_019, "scan 99999999999")).toBe('{"id":900019,"ok":false,"reason":"bad"}');
    expect(await raw(900_020, "find essay'")).toBe('{"id":900020,"ok":false,"reason":"bad"}');
    expect(await raw(900_021, "find")).toBe('{"id":900021,"ok":false,"reason":"bad"}');
    expect(await raw(900_022, "find Essay")).toBe('{"id":900022,"ok":false,"reason":"bad"}');
  });
});
