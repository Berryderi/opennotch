import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  appDataDir,
  CONTROL_IDLE_DEFAULT_MS,
  controlIdleMs,
  controlMode,
  defaultConfig,
  expandEnv,
  folderEntries,
  GAZE_IDLE_DEFAULT_MS,
  gazeIdleMs,
  loadConfig,
  parseUserDirs,
  saveConfigPatch,
  websiteEntries,
} from "../src/core/config";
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

  it("loads an old file with settings that are gone, and saving keeps them as they were", () => {
    const dir = tmp();
    const old = { hotkey: "Control+Alt+O", bridgeEnabled: "yes", bridgePort: 99_999 };
    writeFileSync(path.join(dir, "config.json"), JSON.stringify(old));
    const { log, events } = recording();
    expect(loadConfig(dir, log, "win32").config.websites).toEqual(defaultConfig("win32").websites);
    expect(events).toEqual([]);
    expect(saveConfigPatch(dir, { controlMode: "head" }, nullLogger)).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, "config.json"), "utf8"))).toEqual({ ...old, controlMode: "head" });
  });

  it("fills keys missing from an older config with defaults", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ hotkey: "Control+Alt+O" }));
    const r = loadConfig(dir, nullLogger, "win32");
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

describe("voice control keys", () => {
  it("gives an older config the voice defaults, and leaves controlMode unchosen", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ hotkey: "Control+Alt+O" }));
    const { log, events } = recording();
    const c = loadConfig(dir, log, "win32").config;
    expect(c.controlMode).toBeUndefined();
    expect(controlMode(c)).toBe("voice");
    expect(c.voiceAi).toBe(true);
    expect(c.voiceAiModel).toBe("qwen3:8b");
    expect(c.voiceAiPort).toBe(11434);
    expect(c.voiceWakeWord).toBeUndefined();
    expect(c.voiceAgent).toBe(true);
    expect(c.voiceAgentCommands).toBe(false);
    expect(events).toEqual([]);
  });

  it("the PC agent is on unless voiceAgent is false; a value that is not true or false is off, and says so", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceAgent: true }));
    expect(loadConfig(dir, nullLogger, "win32").config.voiceAgent).toBe(true);
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceAgent: false }));
    expect(loadConfig(dir, nullLogger, "win32").config.voiceAgent).toBe(false);
    for (const voiceAgent of ["yes", 1, null, [true], {}]) {
      writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceAgent }));
      const { log, events } = recording();
      expect(loadConfig(dir, log, "win32").config.voiceAgent).toBe(false);
      expect(events).toEqual(["config_value_invalid"]);
    }
  });

  it("keeps the user's own voice keys", () => {
    const dir = tmp();
    writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ controlMode: "head", voiceAi: false, voiceAiModel: "llama3.2:3b", voiceAiPort: 11500, voiceWakeWord: "jev" }),
    );
    const { log, events } = recording();
    const c = loadConfig(dir, log, "win32").config;
    expect(controlMode(c)).toBe("head");
    expect(c.controlMode).toBe("head");
    expect(c.voiceAi).toBe(false);
    expect(c.voiceAiModel).toBe("llama3.2:3b");
    expect(c.voiceAiPort).toBe(11500);
    expect(c.voiceWakeWord).toBe("jev");
    expect(events).toEqual([]);
  });

  it.each([["eyes"], ["Voice"], [1], [null], [["head"]], [{}]])("treats controlMode %j as never chosen, and says so", (controlModeValue) => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ controlMode: controlModeValue, voiceAiPort: 11500 }));
    const { log, events } = recording();
    const c = loadConfig(dir, log, "win32").config;
    expect(c.controlMode).toBeUndefined();
    expect(controlMode(c)).toBe("voice");
    expect(c.voiceAiPort).toBe(11500);
    expect(events).toEqual(["config_value_invalid"]);
  });

  it.each([["yes"], [0], [1], [null], [[true]], [{}]])("falls back to voiceAi on for %j, and says so", (voiceAi) => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceAi }));
    const { log, events } = recording();
    expect(loadConfig(dir, log, "win32").config.voiceAi).toBe(true);
    expect(events).toEqual(["config_value_invalid"]);
  });

  it.each([[""], ["   "], [5], [null], [["qwen3:8b"]], [{}]])("falls back to qwen3:8b for voiceAiModel %j, and says so", (voiceAiModel) => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceAiModel }));
    const { log, events } = recording();
    expect(loadConfig(dir, log, "win32").config.voiceAiModel).toBe("qwen3:8b");
    expect(events).toEqual(["config_value_invalid"]);
  });

  it.each([[0], [-1], [65536], [1.5], ["11434"], [null], [true], [[11434]], [{}]])("falls back to port 11434 for voiceAiPort %j, and says so", (voiceAiPort) => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceAiPort }));
    const { log, events } = recording();
    expect(loadConfig(dir, log, "win32").config.voiceAiPort).toBe(11434);
    expect(events).toEqual(["config_value_invalid"]);
  });

  it("accepts the edges of the port range, and falls back for an infinite one (1e999 parses as Infinity)", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), '{ "voiceAiPort": 65535 }');
    expect(loadConfig(dir, nullLogger, "win32").config.voiceAiPort).toBe(65535);
    writeFileSync(path.join(dir, "config.json"), '{ "voiceAiPort": 1 }');
    expect(loadConfig(dir, nullLogger, "win32").config.voiceAiPort).toBe(1);
    writeFileSync(path.join(dir, "config.json"), '{ "voiceAiPort": 1e999 }');
    expect(loadConfig(dir, nullLogger, "win32").config.voiceAiPort).toBe(11434);
  });

  it.each([[""], ["  "], [5], [null], [["jev"]], [{}]])("drops an invalid voiceWakeWord %j (no wake word), and says so", (voiceWakeWord) => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceWakeWord }));
    const { log, events } = recording();
    expect(loadConfig(dir, log, "win32").config.voiceWakeWord).toBeUndefined();
    expect(events).toEqual(["config_value_invalid"]);
  });

  it("turns agent commands on only for voiceAgentCommands true; anything else is off, and says so", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceAgentCommands: true }));
    expect(loadConfig(dir, nullLogger, "win32").config.voiceAgentCommands).toBe(true);
    for (const voiceAgentCommands of ["yes", 1, null, [true], {}]) {
      writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceAgentCommands }));
      const { log, events } = recording();
      expect(loadConfig(dir, log, "win32").config.voiceAgentCommands).toBe(false);
      expect(events).toEqual(["config_value_invalid"]);
    }
  });

  it("does not write the voice keys into a fresh config file (but the config in memory has the defaults)", () => {
    const dir = tmp();
    const r = loadConfig(dir, nullLogger, "win32");
    const onDisk = JSON.parse(readFileSync(r.file, "utf8"));
    for (const key of ["controlMode", "voiceAi", "voiceAiModel", "voiceAiPort", "voiceWakeWord", "voiceAgent", "voiceAgentCommands"]) expect(onDisk).not.toHaveProperty(key);
    expect(r.config.voiceAi).toBe(true);
  });

  it("defaults: voice mode unchosen, AI on, qwen3:8b on Ollama's own port, no wake word, agent on, its commands off", () => {
    for (const platform of ["win32", "linux"] as const) {
      const c = defaultConfig(platform);
      expect(c.controlMode).toBeUndefined();
      expect(c.voiceAi).toBe(true);
      expect(c.voiceAiModel).toBe("qwen3:8b");
      expect(c.voiceAiPort).toBe(11434);
      expect(c.voiceWakeWord).toBeUndefined();
      expect(c.voiceAgent).toBe(true);
      expect(c.voiceAgentCommands).toBe(false);
    }
  });
});

describe("controlIdleMs", () => {
  it("is 5 min for voice mode and 2 min for head mode", () => {
    expect(CONTROL_IDLE_DEFAULT_MS).toEqual({ voice: 300_000, head: 120_000 });
    expect(controlIdleMs({ ...defaultConfig("win32"), controlMode: "voice" })).toBe(300_000);
    expect(controlIdleMs({ ...defaultConfig("win32"), controlMode: "head" })).toBe(120_000);
  });
  it("is the voice time when the mode was never chosen", () => {
    expect(controlIdleMs(defaultConfig("win32"))).toBe(300_000);
  });
  it("keeps icon mode's 30 s for head mode with gazeMode icons", () => {
    expect(controlIdleMs({ ...defaultConfig("win32"), controlMode: "head", gazeMode: "icons" })).toBe(30_000);
  });
  it("does not let gazeMode icons shorten voice mode", () => {
    expect(controlIdleMs({ ...defaultConfig("win32"), controlMode: "voice", gazeMode: "icons" })).toBe(300_000);
  });
  it("lets the user's gazeIdleMs override every mode", () => {
    for (const controlModeValue of ["voice", "head"] as const) {
      for (const gazeMode of ["cursor", "icons"] as const) {
        expect(controlIdleMs({ ...defaultConfig("win32"), controlMode: controlModeValue, gazeMode, gazeIdleMs: 45_000 })).toBe(45_000);
      }
    }
  });
});

describe("saveConfigPatch", () => {
  const read = (dir: string) => JSON.parse(readFileSync(path.join(dir, "config.json"), "utf8"));

  it("sets only the given keys and keeps everything else", () => {
    const dir = tmp();
    const original = { hotkey: "Control+Alt+O", extra: { nested: [1, 2] }, chromeProfiles: { Work: ["w"] } };
    writeFileSync(path.join(dir, "config.json"), JSON.stringify(original, null, 2));
    expect(saveConfigPatch(dir, { controlMode: "head", voiceAi: false }, nullLogger)).toBe(true);
    expect(read(dir)).toEqual({ ...original, controlMode: "head", voiceAi: false });
  });

  it("overwrites a key the file already has", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ controlMode: "voice", hotkey: "x" }));
    saveConfigPatch(dir, { controlMode: "head" }, nullLogger);
    expect(read(dir)).toEqual({ controlMode: "head", hotkey: "x" });
  });

  it("removes a key patched to undefined", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ voiceWakeWord: "jev", hotkey: "x" }));
    saveConfigPatch(dir, { voiceWakeWord: undefined }, nullLogger);
    expect(read(dir)).toEqual({ hotkey: "x" });
  });

  it("writes 2-space JSON and keeps the file's line endings and final newline", () => {
    const dir = tmp();
    const file = path.join(dir, "config.json");
    writeFileSync(file, '{\r\n  "hotkey": "x"\r\n}\r\n');
    saveConfigPatch(dir, { controlMode: "voice" }, nullLogger);
    expect(readFileSync(file, "utf8")).toBe('{\r\n  "hotkey": "x",\r\n  "controlMode": "voice"\r\n}\r\n');

    writeFileSync(file, '{\n  "hotkey": "x"\n}');
    saveConfigPatch(dir, { controlMode: "voice" }, nullLogger);
    expect(readFileSync(file, "utf8")).toBe('{\n  "hotkey": "x",\n  "controlMode": "voice"\n}');
  });

  it("reads a file that starts with a byte-order mark", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), '﻿{ "hotkey": "x" }');
    expect(saveConfigPatch(dir, { controlMode: "head" }, nullLogger)).toBe(true);
    expect(read(dir)).toEqual({ hotkey: "x", controlMode: "head" });
  });

  it("leaves a file that fails to parse alone, and says so", () => {
    const dir = tmp();
    const file = path.join(dir, "config.json");
    writeFileSync(file, "{ nope");
    const { log, events } = recording();
    expect(saveConfigPatch(dir, { controlMode: "head" }, log)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("{ nope");
    expect(events).toEqual(["config_save_failed"]);
  });

  it.each([["[]"], ["null"], ['"text"'], ["5"]])("leaves a file holding %s (not an object) alone", (content) => {
    const dir = tmp();
    const file = path.join(dir, "config.json");
    writeFileSync(file, content);
    const { log, events } = recording();
    expect(saveConfigPatch(dir, { controlMode: "head" }, log)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(content);
    expect(events).toEqual(["config_save_failed"]);
  });

  it("starts a file with just the patch when none exists yet", () => {
    const dir = tmp();
    expect(saveConfigPatch(dir, { controlMode: "voice" }, nullLogger)).toBe(true);
    expect(read(dir)).toEqual({ controlMode: "voice" });
  });

  it("does not log the values it saves", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), "{}");
    const lines: string[] = [];
    const log: Logger = { info: (e, d) => lines.push(JSON.stringify([e, d])), warn: () => {}, error: () => {} };
    saveConfigPatch(dir, { voiceWakeWord: "secretword" }, log);
    expect(lines.join("")).not.toContain("secretword");
    expect(lines.join("")).toContain("voiceWakeWord");
  });

  it("round-trips through loadConfig", () => {
    const dir = tmp();
    loadConfig(dir, nullLogger, "win32");
    saveConfigPatch(dir, { controlMode: "head", voiceAiPort: 12000 }, nullLogger);
    const c = loadConfig(dir, nullLogger, "win32").config;
    expect(controlMode(c)).toBe("head");
    expect(c.voiceAiPort).toBe(12000);
    expect(c.gazeMode).toBe("cursor");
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
