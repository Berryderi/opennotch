import { describe, expect, it } from "vitest";
import { commandFor, launchAll, LaunchError, type Command } from "../src/core/launch";
import { nullLogger } from "../src/core/log";
import type { Entry } from "../src/core/types";
import { E } from "./fixtures";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

describe("commandFor", () => {
  it("opens Start-menu apps through the AppsFolder shell namespace", () => {
    expect(commandFor({ entry: E.claude }, CHROME)).toEqual({ file: "explorer.exe", args: ["shell:AppsFolder\\Claude_pzs8sxrjxfjjc!Claude"] });
  });

  // explorer.exe silently drops custom-protocol URIs like com.epicgames.launcher://…?action=launch
  // (reproduced 2026-09-23); the URL protocol handler opens them.
  it("hands game URIs to the URL protocol handler, not explorer", () => {
    expect(commandFor({ entry: E.rocket }, CHROME)).toEqual({
      file: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", "com.epicgames.launcher://apps/Sugar?action=launch&silent=true"],
    });
  });

  it("opens Chrome profiles and websites with --profile-directory", () => {
    expect(commandFor({ entry: E.chromeSchool }, CHROME)).toEqual({ file: CHROME, args: ["--profile-directory=Profile 5"] });
    expect(commandFor({ entry: E.gmail, profileDir: "Profile 14" }, CHROME)).toEqual({ file: CHROME, args: ["--profile-directory=Profile 14", "https://mail.google.com"] });
    expect(commandFor({ entry: E.classroom }, CHROME)).toEqual({ file: CHROME, args: ["--profile-directory=Profile 5", "https://classroom.google.com"] });
    expect(commandFor({ entry: E.gmail }, CHROME)).toEqual({ file: CHROME, args: ["https://mail.google.com"] });
  });

  it("expands environment variables in folder paths", () => {
    process.env.JL_TEST_HOME = "C:\\Users\\me";
    const folder: Entry = { id: "folder:downloads", kind: "folder", label: "Folder: Downloads", launch: { type: "folder", path: "%JL_TEST_HOME%\\Downloads" } };
    expect(commandFor({ entry: folder }, CHROME)).toEqual({ file: "explorer.exe", args: ["C:\\Users\\me\\Downloads"] });
  });

  it("fails clearly when Chrome is missing", () => {
    expect(() => commandFor({ entry: E.chromeSchool }, null)).toThrow(LaunchError);
  });
});

describe("launchAll", () => {
  it("launches what it can and reports what failed", () => {
    const ran: Command[] = [];
    const outcomes = launchAll([{ entry: E.chromeSchool }, { entry: E.claude }], null, nullLogger, (cmd) => ran.push(cmd));
    expect(outcomes).toEqual([
      { label: "Chrome – school (mvsb.ca)", ok: false, error: "LaunchError: Chrome was not found" },
      { label: "Claude", ok: true },
    ]);
    expect(ran).toHaveLength(1);
  });
});
