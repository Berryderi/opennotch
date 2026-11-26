import { describe, expect, it } from "vitest";
import { browserCommand, commandFor, launchAll, LaunchError, type Command } from "../src/core/launch";
import { nullLogger } from "../src/core/log";
import type { Entry } from "../src/core/types";
import { E } from "./fixtures";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

describe("commandFor", () => {
  it("opens Start-menu apps through the AppsFolder shell namespace", () => {
    expect(commandFor({ entry: E.claude }, CHROME, "win32")).toEqual({ file: "explorer.exe", args: ["shell:AppsFolder\\Claude_pzs8sxrjxfjjc!Claude"] });
  });

  // explorer.exe silently drops custom-protocol URIs like com.epicgames.launcher://…?action=launch
  // (reproduced 2026-09-23); the URL protocol handler opens them.
  it("hands game URIs to the URL protocol handler, not explorer", () => {
    expect(commandFor({ entry: E.rocket }, CHROME, "win32")).toEqual({
      file: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", "com.epicgames.launcher://apps/Sugar?action=launch&silent=true"],
    });
  });

  it("opens Chrome profiles and websites with --profile-directory", () => {
    expect(commandFor({ entry: E.chromeSchool }, CHROME, "win32")).toEqual({ file: CHROME, args: ["--profile-directory=Profile 5"] });
    expect(commandFor({ entry: E.gmail, profileDir: "Profile 14" }, CHROME, "win32")).toEqual({ file: CHROME, args: ["--profile-directory=Profile 14", "https://mail.google.com"] });
    expect(commandFor({ entry: E.classroom }, CHROME, "win32")).toEqual({ file: CHROME, args: ["--profile-directory=Profile 5", "https://classroom.google.com"] });
    expect(commandFor({ entry: E.gmail }, CHROME, "win32")).toEqual({ file: CHROME, args: ["https://mail.google.com"] });
  });

  it("opens a page with the URL it was visited at in that profile", () => {
    expect(commandFor({ entry: E.mapleton, profileDir: "Profile 18" }, CHROME, "win32")).toEqual({
      file: CHROME,
      args: ["--profile-directory=Profile 18", "https://mvsb.learn-example.ca/d2l/home?p=18"],
    });
    expect(commandFor({ entry: E.mapleton }, CHROME, "win32")).toEqual({
      file: CHROME,
      args: ["--profile-directory=Profile 5", "https://mvsb.learn-example.ca/d2l/home?p=5"],
    });
  });

  it("opens a page in a profile it was not found in with its best-used URL", () => {
    expect(commandFor({ entry: E.qrs, profileDir: "Profile 14" }, CHROME, "win32")).toEqual({
      file: CHROME,
      args: ["--profile-directory=Profile 14", "https://mvsb.learn-example.ca/d2l/home/298"],
    });
  });

  it("expands environment variables in folder paths", () => {
    process.env.JL_TEST_HOME = "C:\\Users\\me";
    const folder: Entry = { id: "folder:downloads", kind: "folder", label: "Folder: Downloads", launch: { type: "folder", path: "%JL_TEST_HOME%\\Downloads" } };
    expect(commandFor({ entry: folder }, CHROME, "win32")).toEqual({ file: "explorer.exe", args: ["C:\\Users\\me\\Downloads"] });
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

describe("commandFor on Linux", () => {
  const CHROMIUM = "/snap/bin/chromium";

  it("launches desktop entries with gio, and links and folders with xdg-open", () => {
    const app: Entry = { id: "desktop:claude", kind: "app", label: "Claude", launch: { type: "desktopFile", path: "/usr/share/applications/claude.desktop" } };
    expect(commandFor({ entry: app }, CHROMIUM, "linux")).toEqual({ file: "gio", args: ["launch", "/usr/share/applications/claude.desktop"] });
    expect(commandFor({ entry: E.rocket }, CHROMIUM, "linux")).toEqual({ file: "xdg-open", args: ["com.epicgames.launcher://apps/Sugar?action=launch&silent=true"] });
    const folder: Entry = { id: "folder:downloads", kind: "folder", label: "Folder: Downloads", launch: { type: "folder", path: "/home/u/Downloads" } };
    expect(commandFor({ entry: folder }, CHROMIUM, "linux")).toEqual({ file: "xdg-open", args: ["/home/u/Downloads"] });
  });

  it("opens websites in the chosen profile with the Linux browser", () => {
    expect(commandFor({ entry: E.gmail, profileDir: "Default" }, CHROMIUM, "linux")).toEqual({
      file: CHROMIUM,
      args: ["--profile-directory=Default", "https://mail.google.com"],
    });
  });
});

describe("browserCommand (the agent's search_web)", () => {
  it("opens an https address in Chrome, in a profile folder when given", () => {
    expect(browserCommand("https://youtube.com", "C:/chrome.exe", null)).toEqual({ file: "C:/chrome.exe", args: ["https://youtube.com"] });
    expect(browserCommand("https://youtube.com", "C:/chrome.exe", "Profile 2")).toEqual({ file: "C:/chrome.exe", args: ["--profile-directory=Profile 2", "https://youtube.com"] });
  });

  it("refuses anything but an https address, so it can never be read as a Chrome switch", () => {
    for (const url of ["--disable-web-security", "http://x.com", "file:///c:/x", "javascript:alert(1)", " https://x.com"]) {
      expect(() => browserCommand(url, "C:/chrome.exe", null), url).toThrow(LaunchError);
    }
  });

  it("refuses without Chrome", () => {
    expect(() => browserCommand("https://x.com", null, null)).toThrow(LaunchError);
  });
});
