import { describe, expect, it } from "vitest";
import type { WindowInfo } from "../src/core/control/helper";
import { runningWindow, windowsNamed } from "../src/core/control/windowMatch";

function w(hwnd: number, process: string, title: string, extra: Partial<WindowInfo> = {}): WindowInfo {
  return { hwnd, pid: hwnd, process, title, rect: { x: 0, y: 0, w: 100, h: 100 }, minimized: false, maximized: false, elevated: false, foreground: false, ...extra };
}

const DESK: WindowInfo[] = [
  w(1, "chrome", "Passwords - Google Chrome", { foreground: true }),
  w(2, "notepad", "notes.txt - Notepad"),
  w(3, "ApplicationFrameHost", "Calculator"),
  w(4, "WINWORD", "English Essay.docx - Word"),
  w(5, "explorer", "Home - File Explorer"),
  w(6, "Spotify", "Spotify Premium", { minimized: true }),
];

describe("windowsNamed: whole words of the app or title", () => {
  it.each([
    ["notepad", 2],
    ["calculator", 3],
    ["the calculator app", 3],
    ["word", 4],
    ["my english essay", 4],
    ["file explorer", 5],
    ["spotify", 6],
    ["notes", 2],
  ])("%s -> window %i", (name, hwnd) => {
    expect(windowsNamed(DESK, name).map((x) => x.hwnd)).toEqual([hwnd]);
  });

  it("does not match a word inside another word (word is not in Passwords)", () => {
    expect(windowsNamed([w(1, "chrome", "Passwords - Google Chrome")], "word")).toEqual([]);
  });

  it("needs every word: 'visual studio' is not any window", () => {
    expect(windowsNamed(DESK, "visual studio")).toEqual([]);
  });

  it("a web page can't pose as an app: a browser window never matches by its tab title", () => {
    const spoof = [w(1, "chrome", "Notepad - Google Chrome", { foreground: true }), w(2, "msedge", "Calculator - Microsoft Edge")];
    expect(windowsNamed(spoof, "notepad")).toEqual([]);
    expect(windowsNamed(spoof, "calculator")).toEqual([]);
    // Its own name still counts.
    expect(windowsNamed(spoof, "chrome").map((x) => x.hwnd)).toEqual([1]);
  });

  it("a window named by its app outranks one that only has the words in its title", () => {
    const both = [w(4, "WINWORD", "notepad tips.docx - Word", { foreground: true }), w(2, "notepad", "notes.txt - Notepad")];
    expect(windowsNamed(both, "notepad").map((x) => x.hwnd)).toEqual([2]);
  });

  it("words that name no particular window match nothing", () => {
    expect(windowsNamed(DESK, "the app")).toEqual([]);
    expect(windowsNamed(DESK, "")).toEqual([]);
  });
});

describe("runningWindow: the window an 'open' brings forward instead of launching", () => {
  it("picks the front-most match (the list is front to back)", () => {
    const two = [w(1, "chrome", "x", { foreground: true }), w(7, "notepad", "a.txt - Notepad"), w(8, "notepad", "b.txt - Notepad")];
    expect(runningWindow(two, "notepad")?.hwnd).toBe(7);
  });

  it("prefers the one already in front", () => {
    const two = [w(7, "notepad", "a.txt - Notepad"), w(8, "notepad", "b.txt - Notepad", { foreground: true })];
    expect(runningWindow(two, "notepad")?.hwnd).toBe(8);
  });

  it("never an administrator window: that one is launched again instead", () => {
    expect(runningWindow([w(9, "powershell", "Administrator: Windows PowerShell", { elevated: true })], "powershell")).toBeNull();
  });

  it("'lee chrome' (a Chrome profile) never takes a Chrome window already open: that profile is launched (bug 22:02)", () => {
    expect(runningWindow([w(1, "chrome", "Inbox - Google Chrome", { foreground: true }), w(2, "chrome", "lee - Google Chrome")], "lee chrome")).toBeNull();
  });

  it("null when nothing matches", () => {
    expect(runningWindow(DESK, "discord")).toBeNull();
  });
});
