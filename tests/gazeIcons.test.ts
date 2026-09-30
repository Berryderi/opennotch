import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { desktopIconsScript, parseIcons, readDesktopIcons, toPrimaryWindow, type Display } from "../src/core/gaze/icons";
import { nullLogger } from "../src/core/log";

const FIXTURE = readFileSync(path.join(__dirname, "fixtures", "desktop-icons.json"), "utf8");
const RECORDED_COUNT = 54;
// The recorded desktop's own primary display (1920x1080 at the origin), scale 1 (100%).
const PRIMARY: Display = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };

describe("parseIcons", () => {
  it("parses every row of the recorded fixture", () => {
    expect(parseIcons(FIXTURE)).toHaveLength(RECORDED_COUNT);
  });

  it("keeps both same-named icons, each with its own path (names alone cannot tell them apart)", () => {
    const riotClients = parseIcons(FIXTURE).filter((i) => i.name === "Riot Client");
    expect(riotClients).toHaveLength(2);
    expect(riotClients[0]!.path).not.toBe(riotClients[1]!.path);
  });

  it("keeps a virtual item's ::{GUID} path as-is (Recycle Bin has no file path)", () => {
    const recycleBin = parseIcons(FIXTURE).find((i) => i.name === "Recycle Bin");
    expect(recycleBin?.path).toMatch(/^::\{[0-9A-F-]+\}$/i);
  });

  it("drops malformed rows instead of throwing on the whole list", () => {
    const rows = JSON.stringify([
      { name: "Good", path: "C:\\a.lnk", x: 1, y: 2, w: 3, h: 4 },
      { name: "Missing path", x: 1, y: 2, w: 3, h: 4 },
      { name: "Bad x", path: "C:\\b.lnk", x: "1", y: 2, w: 3, h: 4 },
      { path: "C:\\c.lnk", x: 1, y: 2, w: 3, h: 4 },
      null,
      "not an object",
    ]);
    expect(parseIcons(rows)).toEqual([{ name: "Good", path: "C:\\a.lnk", x: 1, y: 2, w: 3, h: 4 }]);
  });

  it("returns an empty list for invalid JSON", () => {
    expect(parseIcons("{not json")).toEqual([]);
    expect(parseIcons("")).toEqual([]);
  });

  it("returns an empty list when the JSON is valid but not an array", () => {
    expect(parseIcons('{"name":"x"}')).toEqual([]);
  });
});

describe("toPrimaryWindow", () => {
  const icons = parseIcons(FIXTURE);

  it("drops an icon beyond the primary display's right edge (a second monitor)", () => {
    const offScreen = { ...icons[0]!, name: "Second monitor icon", x: 1925 };
    const result = toPrimaryWindow([...icons, offScreen], PRIMARY);
    expect(result.find((i) => i.name === "Second monitor icon")).toBeUndefined();
    expect(result).toHaveLength(icons.length);
  });

  it("divides position and size by the scale factor at 125% scaling", () => {
    const one = icons.find((i) => i.name === "Riot Client" && i.path.includes("Public"))!;
    const scaled = toPrimaryWindow([one], { bounds: PRIMARY.bounds, scaleFactor: 1.25 });
    expect(scaled).toHaveLength(1);
    expect(scaled[0]!.x).toBeCloseTo(one.x / 1.25);
    expect(scaled[0]!.y).toBeCloseTo(one.y / 1.25);
    expect(scaled[0]!.w).toBeCloseTo(one.w / 1.25);
    expect(scaled[0]!.h).toBeCloseTo(one.h / 1.25);
  });

  it("subtracts the primary display's origin when its bounds don't start at 0,0", () => {
    const one = icons.find((i) => i.name === "Riot Client" && i.path.includes("Public"))!;
    const offsetDisplay: Display = { bounds: { x: 10, y: 10, width: 1920, height: 1080 }, scaleFactor: 1 };
    const [result] = toPrimaryWindow([one], offsetDisplay);
    expect(result!.x).toBeCloseTo(one.x - 10);
    expect(result!.y).toBeCloseTo(one.y - 10);
  });

  it("keeps every icon of the recorded desktop inside its own primary display", () => {
    expect(toPrimaryWindow(icons, PRIMARY)).toHaveLength(RECORDED_COUNT);
  });
});

describe("readDesktopIcons", () => {
  it("logs the count and returns the parsed icons on success", async () => {
    const logged: Record<string, unknown>[] = [];
    const log = { ...nullLogger, info: (event: string, data?: Record<string, unknown>) => logged.push({ event, ...data }) };
    const icons = await readDesktopIcons("C:\\app\\resources\\desktop-icons.ps1", log, async () => ({ stdout: FIXTURE }));
    expect(icons).toHaveLength(RECORDED_COUNT);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.event).toBe("gaze_icons_read");
    expect(logged[0]!.count).toBe(RECORDED_COUNT);
    expect(typeof logged[0]!.ms).toBe("number");
  });

  it("logs the error and returns [] on failure, without ever logging icon names or paths", async () => {
    const logged: Record<string, unknown>[] = [];
    const log = { ...nullLogger, error: (event: string, data?: Record<string, unknown>) => logged.push({ event, ...data }) };
    const icons = await readDesktopIcons("C:\\app\\resources\\desktop-icons.ps1", log, async () => {
      throw new Error("powershell.exe exited with code 1");
    });
    expect(icons).toEqual([]);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.event).toBe("gaze_icons_failed");
    expect(logged[0]!.error).toContain("powershell.exe exited");
    expect(JSON.stringify(logged)).not.toMatch(/Riot Client|Recycle Bin/);
  });
});

describe("desktop items with non-ASCII names", () => {
  // ®, é and 中 were each mangled when powershell.exe wrote in the console's code page (437).
  const NON_ASCII = "Rocket League® café 中文";
  // Longer than MAX_PATH (260), which the reader's buffers used to cut to.
  const LONG_PATH = `C:\\Users\\user\\OneDrive\\Desktop\\${"deep folder\\".repeat(30)}${NON_ASCII}.url`;
  const row = { name: NON_ASCII, path: LONG_PATH, x: 38, y: 31, w: 76, h: 48 };

  it("keeps UTF-8 names and paths (and a path over 260 characters) exactly as the reader wrote them", async () => {
    const icons = await readDesktopIcons("C:\\app\\resources\\desktop-icons.ps1", nullLogger, async () => ({ stdout: `${JSON.stringify([row])}\r\n` }));
    expect(icons).toEqual([row]);
  });

  // Runs the real script's preamble (everything before its Add-Type) in powershell.exe with the
  // reader's own flags, then prints a row: never the user's desktop.
  it.runIf(process.platform === "win32")(
    "desktop-icons.ps1 makes powershell.exe write UTF-8, so Node reads ®, é and 中 intact",
    async () => {
      const script = readFileSync(path.join(__dirname, "..", "resources", "desktop-icons.ps1"), "utf8");
      const preamble = script.slice(0, script.indexOf("Add-Type"));
      const probe = path.join(mkdtempSync(path.join(os.tmpdir(), "jl-icons-enc-")), "probe.ps1");
      // With a BOM, Windows PowerShell 5.1 reads the probe's own literal as UTF-8.
      writeFileSync(probe, `﻿${preamble}'${JSON.stringify([row])}'\n`, "utf8");
      expect(await readDesktopIcons(probe, nullLogger)).toEqual([row]);
    },
    30_000,
  );
});

describe("desktop-icons.ps1 failing", () => {
  // Runs the real script's preamble, then a .NET call that throws (as the reader does when it cannot
  // find the desktop's list view): never the user's desktop.
  it.runIf(process.platform === "win32")(
    "a throw in the reader makes powershell.exe fail, so it is logged as gaze_icons_failed, not read as an empty desktop",
    async () => {
      const script = readFileSync(path.join(__dirname, "..", "resources", "desktop-icons.ps1"), "utf8");
      const preamble = script.slice(0, script.indexOf("Add-Type"));
      const probe = path.join(mkdtempSync(path.join(os.tmpdir(), "jl-icons-fail-")), "probe.ps1");
      writeFileSync(probe, `${preamble}"[" + ([int]::Parse("x")) + "]"\n`, "utf8");
      const events: string[] = [];
      const log = { info: (e: string) => void events.push(e), warn: (e: string) => void events.push(e), error: (e: string) => void events.push(e) };
      expect(await readDesktopIcons(probe, log)).toEqual([]);
      expect(events).toEqual(["gaze_icons_failed"]);
    },
    30_000,
  );
});

describe("desktopIconsScript", () => {
  it("points at the script under the app's resources folder", () => {
    expect(desktopIconsScript("C:\\Program Files\\jev-launcher")).toBe(path.join("C:\\Program Files\\jev-launcher", "resources", "desktop-icons.ps1"));
  });
});
