import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, expandEnv, folderEntries, loadConfig, websiteEntries } from "../src/core/config";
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
    const r = loadConfig(dir, nullLogger);
    expect(r.created).toBe(true);
    expect(existsSync(r.file)).toBe(true);
    expect(r.config).toEqual(DEFAULT_CONFIG);
  });

  it("keeps the user's broken file and runs on defaults", () => {
    const dir = tmp();
    const file = path.join(dir, "config.json");
    writeFileSync(file, "{ nope");
    const { log, events } = recording();
    const r = loadConfig(dir, log);
    expect(r.config).toEqual(DEFAULT_CONFIG);
    expect(readFileSync(file, "utf8")).toBe("{ nope");
    expect(events).toEqual(["config_invalid"]);
  });

  it("caps Jev spending at US$0.10 a day and US$2 a month by default", () => {
    const r = loadConfig(tmp(), nullLogger);
    expect(r.config.jevDailyCapUsd).toBe(0.1);
    expect(r.config.jevMonthlyCapUsd).toBe(2);
  });

  it("fills keys missing from an older config with defaults", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ hotkey: "Control+Alt+O" }));
    const r = loadConfig(dir, nullLogger);
    expect(r.config.hotkey).toBe("Control+Alt+O");
    expect(r.config.websites).toEqual(DEFAULT_CONFIG.websites);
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
});
