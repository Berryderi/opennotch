import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appDataDir, defaultConfig, expandEnv, folderEntries, GAZE_IDLE_DEFAULT_MS, gazeIdleMs, loadConfig, parseUserDirs, websiteEntries } from "../src/core/config";
import { nullLogger, type Logger } from "../src/core/log";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "jl-cfg-"));
const recording = () => {
  const events: string[] = [];
  const log: Logger = { info: () => {}, warn: (e) => events.push(e), error: (e) => events.push(e) };
  return { log, events };
};

describe("loadConfig", () => {
  it("creates the config from defaults on first run", () => {
    const dir = tmp();
    const r = loadConfig(dir, nullLogger, "win32");
    expect(r.created).toBe(true);
    expect(existsSync(r.file)).toBe(true);
    expect(r.config).toEqual(defaultConfig("win32"));
  });

  it("keeps the user's broken file and runs on defaults", () => {
    const dir = tmp();
    const file = path.join(dir, "config.json");
    writeFileSync(file, "{ nope");
    const { log, events } = recording();
    const r = loadConfig(dir, log, "win32");
    expect(r.config).toEqual(defaultConfig("win32"));
    expect(readFileSync(file, "utf8")).toBe("{ nope");
    expect(events).toEqual(["config_invalid"]);
  });

  it("fills keys missing from an older config with defaults", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ hotkey: "Control+Alt+O" }));
    const r = loadConfig(dir, nullLogger, "win32");
    expect(r.config.hotkey).toBe("Control+Alt+O");
    expect(r.config.websites).toEqual(defaultConfig("win32").websites);
  });

  it("gives an older config without the gaze keys the gaze defaults", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ hotkey: "Control+Alt+O" }));
    const r = loadConfig(dir, nullLogger, "win32");
    expect(r.config.gazeHotkey).toBe("Control+Alt+G");
    expect(r.config.gazeIdleMs).toBeUndefined();
    expect(r.config.gazeMode).toBe("cursor");
    expect(gazeIdleMs(r.config)).toBe(120_000);
  });

  it("keeps the user's own gaze keys", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ gazeHotkey: "Control+Alt+H", gazeIdleMs: 10_000 }));
    const r = loadConfig(dir, nullLogger, "win32");
    expect(r.config.gazeHotkey).toBe("Control+Alt+H");
    expect(r.config.gazeIdleMs).toBe(10_000);
  });

  // A bad value would turn gaze mode off after one tick, or (a non-string hotkey) make Electron throw.
  it.each([["abc"], [0], [-5], [null], [true], [[1000]], [{}]])("drops an invalid gazeIdleMs %j (each mode then uses its own default), and says so", (gazeIdleMs) => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ gazeIdleMs, gazeHotkey: "Control+Alt+H" }));
    const { log, events } = recording();
    const r = loadConfig(dir, log, "win32");
    expect(r.config.gazeIdleMs).toBeUndefined();
    expect(r.config.gazeHotkey).toBe("Control+Alt+H");
    expect(events).toEqual(["config_value_invalid"]);
  });

  it("falls back to the default gazeIdleMs for a number too big to be finite (1e999 parses as Infinity)", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), '{ "gazeIdleMs": 1e999 }');
    expect(loadConfig(dir, nullLogger, "win32").config.gazeIdleMs).toBeUndefined();
  });

  it.each([[5], [null], [["Control+Alt+H"]], [{}]])("falls back to the default gazeHotkey for %j, and says so", (gazeHotkey) => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ gazeHotkey, gazeIdleMs: 10_000 }));
    const { log, events } = recording();
    const r = loadConfig(dir, log, "win32");
    expect(r.config.gazeHotkey).toBe("Control+Alt+G");
    expect(r.config.gazeIdleMs).toBe(10_000);
    expect(events).toEqual(["config_value_invalid"]);
  });

  it("keeps icon mode when the user chose it", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ gazeMode: "icons" }));
    const { log, events } = recording();
    expect(loadConfig(dir, log, "win32").config.gazeMode).toBe("icons");
    expect(events).toEqual([]);
  });

  it.each([["eyes"], ["Icons"], [1], [null], [["icons"]]])("falls back to cursor mode for gazeMode %j, and says so", (gazeMode) => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ gazeMode, gazeIdleMs: 10_000 }));
    const { log, events } = recording();
    const r = loadConfig(dir, log, "win32");
    expect(r.config.gazeMode).toBe("cursor");
    expect(r.config.gazeIdleMs).toBe(10_000);
    expect(events).toEqual(["config_value_invalid"]);
  });

  it("never writes an idle time into a fresh config", () => {
    const dir = tmp();
    const r = loadConfig(dir, nullLogger, "win32");
    expect(JSON.parse(readFileSync(r.file, "utf8"))).not.toHaveProperty("gazeIdleMs");
  });
});

describe("gazeIdleMs", () => {
  it("is 30 s for icon mode (as v1) and 2 min for cursor mode", () => {
    expect(GAZE_IDLE_DEFAULT_MS).toEqual({ icons: 30_000, cursor: 120_000 });
    expect(gazeIdleMs({ ...defaultConfig("win32"), gazeMode: "icons" })).toBe(30_000);
    expect(gazeIdleMs({ ...defaultConfig("win32"), gazeMode: "cursor" })).toBe(120_000);
  });
  it("uses the user's own gazeIdleMs in either mode", () => {
    expect(gazeIdleMs({ ...defaultConfig("win32"), gazeMode: "icons", gazeIdleMs: 45_000 })).toBe(45_000);
    expect(gazeIdleMs({ ...defaultConfig("win32"), gazeMode: "cursor", gazeIdleMs: 45_000 })).toBe(45_000);
  });
});

describe("defaultConfig", () => {
  it("contains nothing personal: no profiles, no fixed project folder", () => {
    const c = defaultConfig("win32");
    expect(c.chromeProfiles).toEqual({});
    expect(c.personalProfiles).toEqual([]);
    expect(c.websites.every((w) => w.defaultProfile === undefined)).toBe(true);
    expect(c.folders.map((f) => f.path)).toEqual(["shell:Downloads", "shell:Personal", "shell:Desktop"]);
  });

  it("has gaze mode on Ctrl+Alt+G in cursor mode, with no idle time written (each mode has its own default)", () => {
    for (const platform of ["win32", "linux"] as const) {
      const c = defaultConfig(platform);
      expect(c.gazeHotkey).toBe("Control+Alt+G");
      expect(c.gazeMode).toBe("cursor");
      expect(c.gazeIdleMs).toBeUndefined();
    }
  });

  it("uses the XDG user folders on Linux", () => {
    const dirs = parseUserDirs('XDG_DOWNLOAD_DIR="$HOME/Téléchargements"\nXDG_DESKTOP_DIR="$HOME/Desktop"\n', "/home/u");
    const c = defaultConfig("linux", "/home/u", dirs);
    expect(c.folders).toEqual([
      { name: "Downloads", path: "/home/u/Téléchargements" },
      { name: "Documents", path: "/home/u/Documents" },
      { name: "Desktop", path: "/home/u/Desktop" },
    ]);
  });
});

describe("appDataDir", () => {
  it("follows each platform's convention", () => {
    expect(appDataDir("win32", { APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Roaming\\jev-launcher");
    expect(appDataDir("linux", {}, "/home/u")).toBe("/home/u/.config/jev-launcher");
    expect(appDataDir("linux", { XDG_CONFIG_HOME: "/cfg" }, "/home/u")).toBe("/cfg/jev-launcher");
  });
});

describe("websiteEntries", () => {
  it("skips websites whose url is not http(s)", () => {
    const { log, events } = recording();
    const entries = websiteEntries(
      [
        { name: "Evil", url: "--headless" },
        { name: "Google Classroom", url: "https://classroom.google.com", defaultProfile: "Profile 5" },
      ],
      log,
    );
    expect(entries).toEqual([
      {
        id: "web:google-classroom",
        kind: "website",
        label: "Website: Google Classroom",
        launch: { type: "website", url: "https://classroom.google.com", defaultProfile: "Profile 5" },
      },
    ]);
    expect(events).toEqual(["website_skipped"]);
  });
});

describe("folders", () => {
  it("labels folder entries", () => {
    expect(folderEntries([{ name: "projects", path: "D:\\dev\\projects" }])).toEqual([
      { id: "folder:projects", kind: "folder", label: "Folder: projects", launch: { type: "folder", path: "D:\\dev\\projects" } },
    ]);
  });

  it("expands %VAR% and leaves unknown variables alone", () => {
    process.env.JL_TEST_DIR = "C:\\x";
    expect(expandEnv("%JL_TEST_DIR%\\y")).toBe("C:\\x\\y");
    expect(expandEnv("%JL_NOPE%\\y")).toBe("%JL_NOPE%\\y");
  });

  it("expands $VAR, ${VAR} and a leading ~", () => {
    expect(expandEnv("~/Downloads", {}, "/home/u")).toBe("/home/u/Downloads");
    expect(expandEnv("$HOME/x/${USER}", { HOME: "/home/u", USER: "u" }, "/home/u")).toBe("/home/u/x/u");
  });
});
