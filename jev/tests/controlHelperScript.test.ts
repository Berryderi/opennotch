import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ControlHelper, MAX_ELEMENTS, MAX_NAME_CHARS, type WindowInfo } from "../src/core/control/helper";
import type { HelperProcess } from "../src/core/helperClient";
import { nullLogger } from "../src/core/log";
import { spawnHelperProcess } from "../src/core/screen/helperProcess";

const SCRIPT = path.join(__dirname, "..", "resources", "control-helper.ps1");
// These are caps on how long a reply may take, not waits: every test below returns the moment the helper answers.
// They are wide because the helper is a PowerShell script (compiling C# on start, UI Automation for a scan) and on a
// busy PC any of it can need several times longer than on an idle one.
const QUICK_TIMEOUT_MS = 30_000;
const SCAN_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 90_000;
const TEST_TIMEOUT_MS = 60_000;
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
  vi.setConfig({ testTimeout: TEST_TIMEOUT_MS });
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
      scanTimeoutMs: SCAN_TIMEOUT_MS,
      startTimeoutMs: START_TIMEOUT_MS,
    });
    await helper.start();
  }, START_TIMEOUT_MS + 5000);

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
  }, SCAN_TIMEOUT_MS + 5000);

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
    // The pointer is the owner's too: if they move it while this runs, a changed position proves nothing about the
    // helper. So the whole check is repeated (up to 5 times) and must see the pointer stay where it was at least once
    // with every hit valid; a helper that moved the pointer would show it moved every time.
    let stayed = false;
    for (let attempt = 0; attempt < 5 && !stayed; attempt++) {
      const at = await helper.pointer();
      const hit = await helper.hit(at);
      if (hit.ok) {
        expect(hit.hwnd).toBeGreaterThan(0);
        expect(hit.names.length).toBeLessThanOrEqual(8);
        for (const name of hit.names) expect(name.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
      } else {
        expect(["elevated", "blocked", "gone"]).toContain(hit.reason);
      }
      const after = await helper.pointer();
      stayed = after.x === at.x && after.y === at.y;
    }
    expect(stayed).toBe(true);
  }, SCAN_TIMEOUT_MS * 5 + 5000);

  it("searches the file index by name: a word no file has gives an empty list (prints nothing it found)", async () => {
    const found = await helper.find(["zqxjvkwplm"]);
    expect(found).toEqual({ ok: true, items: [] });
  });

  it("reads PC facts in valid shapes (prints nothing it read)", async () => {
    const disk = await helper.sysinfo("disk");
    expect(disk.topic === "disk" && disk.drives.some((d) => d.name === "C:\\" && d.total > 0)).toBe(true);
    const battery = await helper.sysinfo("battery");
    expect(battery.topic).toBe("battery");
    const network = await helper.sysinfo("network");
    expect(network.topic === "network" && network.adapters.length > 0).toBe(true);
    const volume = await helper.sysinfo("volume");
    expect(volume.topic).toBe("volume");
    // No address of any kind in the reply line: no IPv4 dotted quad, no MAC.
    const line = await raw(900_023, "sysinfo network");
    expect(line).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(line).not.toMatch(/\b[0-9A-F]{2}([-:])[0-9A-F]{2}(\1[0-9A-F]{2}){4}\b/i);
  });

  it("answers 'bad' to an unknown sysinfo topic", async () => {
    expect(await raw(900_024, "sysinfo serial")).toBe('{"id":900024,"ok":false,"reason":"bad"}');
    expect(await raw(900_025, "sysinfo")).toBe('{"id":900025,"ok":false,"reason":"bad"}');
    expect(await raw(900_026, "sysinfo disk extra")).toBe('{"id":900026,"ok":false,"reason":"bad"}');
  });

  it("answers 'bad' to a chord outside the allowlist, bad text and unknown commands, sending nothing", async () => {
    expect(await raw(900_010, "keys ctrl+alt+delete -")).toBe('{"id":900010,"ok":false,"reason":"bad"}');
    expect(await raw(900_011, "keys win+r -")).toBe('{"id":900011,"ok":false,"reason":"bad"}');
    expect(await raw(900_012, "type !!!notbase64 1")).toBe('{"id":900012,"ok":false,"reason":"bad"}');
    expect(await raw(900_013, `type ${Buffer.from("a".repeat(501)).toString("base64")} 1`)).toBe('{"id":900013,"ok":false,"reason":"bad"}');
    expect(await raw(900_014, `type ${Buffer.from("a\nb").toString("base64")} 1`)).toBe('{"id":900014,"ok":false,"reason":"bad"}');
    expect(await raw(900_015, "dance")).toBe('{"id":900015,"ok":false,"reason":"bad"}');
    expect(await raw(900_016, "click 1 1 middle 1")).toBe('{"id":900016,"ok":false,"reason":"bad"}');
    expect(await raw(900_017, "scroll - 0")).toBe('{"id":900017,"ok":false,"reason":"bad"}');
    expect(await raw(900_018, "movewin 1 0 0 0 100")).toBe('{"id":900018,"ok":false,"reason":"bad"}');
    expect(await raw(900_019, "scan 99999999999")).toBe('{"id":900019,"ok":false,"reason":"bad"}');
    expect(await raw(900_020, "find essay'")).toBe('{"id":900020,"ok":false,"reason":"bad"}');
    expect(await raw(900_021, "find")).toBe('{"id":900021,"ok":false,"reason":"bad"}');
    expect(await raw(900_022, "find Essay")).toBe('{"id":900022,"ok":false,"reason":"bad"}');
    // Media keys outside the four, and none at all: refused (a real one is never sent from a test: it would act).
    expect(await raw(900_023, "media louder")).toBe('{"id":900023,"ok":false,"reason":"bad"}');
    expect(await raw(900_024, "media")).toBe('{"id":900024,"ok":false,"reason":"bad"}');
    expect(await raw(900_025, "media PLAY_PAUSE")).toBe('{"id":900025,"ok":false,"reason":"bad"}');
    // Power: anything but lock or sleep is refused (a real lock or sleep is never sent from a test).
    expect(await raw(900_026, "power restart")).toBe('{"id":900026,"ok":false,"reason":"bad"}');
    expect(await raw(900_027, "power hibernate")).toBe('{"id":900027,"ok":false,"reason":"bad"}');
    expect(await raw(900_028, "power")).toBe('{"id":900028,"ok":false,"reason":"bad"}');
    expect(await raw(900_029, "power lock now")).toBe('{"id":900029,"ok":false,"reason":"bad"}');
    // Radios and the media session (issue #35): anything but the fixed words is refused before Windows is asked.
    expect(await raw(900_030, "radio wifi maybe")).toBe('{"id":900030,"ok":false,"reason":"bad"}');
    expect(await raw(900_031, "radio cellular on")).toBe('{"id":900031,"ok":false,"reason":"bad"}');
    expect(await raw(900_032, "radio bluetooth")).toBe('{"id":900032,"ok":false,"reason":"bad"}');
    expect(await raw(900_033, "smtc louder")).toBe('{"id":900033,"ok":false,"reason":"bad"}');
    expect(await raw(900_034, "smtc")).toBe('{"id":900034,"ok":false,"reason":"bad"}');
  });

  // Issue #35, untested on the Mac: reads only ("-" and "now"), so nothing is switched, played or paused.
  it("reads the Wi-Fi and Bluetooth radios and the media session without changing them", async () => {
    for (const kind of ["wifi", "bluetooth"] as const) {
      // A read asks no access, so it is never "blocked": on/off, or null when there is no such radio.
      const read = await helper.radio(kind, null);
      expect(read.ok, kind).toBe(true);
      if (read.ok) expect(read.on === null || typeof read.on === "boolean", kind).toBe(true);
    }
    const now = await helper.mediaSession("now");
    expect(typeof now.done).toBe("boolean");
    if (now.now !== null) expect(["playing", "paused", "stopped", "other"]).toContain(now.now.status);
  }, SCAN_TIMEOUT_MS * 3);

  it("reads the theme and the brightness without changing either, and whether it runs as administrator", async () => {
    const theme = await helper.theme(null);
    expect(["dark", "light"]).toContain(theme.apps);
    expect(["dark", "light"]).toContain(theme.system);
    const level = await helper.brightness(null);
    expect(level === null || (Number.isInteger(level) && level >= 0 && level <= 100)).toBe(true);
    // The test runner is not elevated, so neither is the helper it starts.
    expect(await helper.elevated()).toBe(false);
  });

  it("refuses bad settings and file requests before changing anything", async () => {
    const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
    const bad = (id: number) => `{"id":${id},"ok":false,"reason":"bad"}`;
    const nowhere = "C:\\jev-agent-no-such-folder-zq\\x.txt";
    expect(await raw(900_030, "setvolume 101 -")).toBe(bad(900_030));
    expect(await raw(900_031, "setvolume - -")).toBe(bad(900_031));
    expect(await raw(900_032, "setvolume 10 loud")).toBe(bad(900_032));
    expect(await raw(900_033, "brightness 101")).toBe(bad(900_033));
    expect(await raw(900_034, "theme purple")).toBe(bad(900_034));
    expect(await raw(900_035, "recycle !!!notbase64")).toBe(bad(900_035));
    expect(await raw(900_036, `recycle ${b64("notes.txt")}`)).toBe(bad(900_036));
    expect(await raw(900_037, `recycle ${b64("\\\\server\\share\\x.txt")}`)).toBe(bad(900_037));
    expect(await raw(900_038, `recycle ${b64("C:\\Users\\*.txt")}`)).toBe(bad(900_038));
    expect(await raw(900_039, `recycle ${b64("C:\\Users\\..\\x.txt")}`)).toBe(bad(900_039));
    expect(await raw(900_040, `recycle ${b64("C:\\x.txt:stream")}`)).toBe(bad(900_040));
    expect(await raw(900_041, `recycle ${b64(nowhere)}`)).toBe('{"id":900041,"ok":false,"reason":"gone"}');
    expect(await raw(900_042, `move ${b64(nowhere)} ${b64("C:\\jev-agent-no-such-folder-zq\\y.txt")}`)).toBe('{"id":900042,"ok":false,"reason":"gone"}');
    expect(await raw(900_043, `move ${b64(nowhere)}`)).toBe(bad(900_043));
    expect(await raw(900_044, "elevated now")).toBe(bad(900_044));
  });

  it("refuses to recycle on a drive with no Recycle Bin (a drive letter that isn't there), touching no file", async () => {
    const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
    const free = "QRSTUVWXYZ".split("").find((l) => !existsSync(`${l}:\\`));
    if (!free) return; // every letter in use: nothing to check here
    expect(await raw(900_045, `recycle ${b64(`${free}:\\jev\\x.txt`)}`)).toBe('{"id":900045,"ok":false,"reason":"nobin"}');
  });
});
