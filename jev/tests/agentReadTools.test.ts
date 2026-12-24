import { describe, expect, it } from "vitest";
import {
  capText,
  checkArgs,
  cpuLoadPercent,
  decodeText,
  formatApps,
  formatBattery,
  formatDisk,
  formatFiles,
  formatMemory,
  formatNetwork,
  formatRunningApps,
  formatScreen,
  formatTime,
  formatVolume,
  formatWindows,
  matchApps,
  pickWindow,
  readKind,
  TOOL_TEXT_CAP,
} from "../src/core/agent/readTools";
import { toolByName, type ToolSpec } from "../src/core/agent/tools";
import type { ScanReply, UiElement, WindowInfo } from "../src/core/control/helper";
import type { ScreenInfo } from "../src/core/control/screens";
import type { Entry } from "../src/core/types";
import { E } from "./fixtures";

const rect = (x: number, y: number, w = 800, h = 600) => ({ x, y, w, h });
const win = (over: Partial<WindowInfo>): WindowInfo => ({
  hwnd: 1,
  pid: 10,
  process: "notepad",
  title: "Untitled - Notepad",
  rect: rect(100, 100),
  minimized: false,
  maximized: false,
  elevated: false,
  foreground: false,
  ...over,
});
const screens: ScreenInfo[] = [
  { number: 1, id: 1, primary: true, bounds: rect(0, 0, 1920, 1080), work: rect(0, 0, 1920, 1040) },
  { number: 2, id: 2, primary: false, bounds: rect(1920, 0, 1920, 1080), work: rect(1920, 0, 1920, 1040) },
];
const el = (type: string, name: string, over: Partial<UiElement> = {}): UiElement => ({ type, name, rect: rect(0, 0, 10, 10), enabled: true, editable: false, password: false, ...over });

describe("capText", () => {
  it("leaves short text alone", () => {
    expect(capText("hello")).toBe("hello");
  });

  it("cuts long text to the cap and says how much was left out", () => {
    const out = capText("x".repeat(10_000));
    expect(out.length).toBeLessThanOrEqual(TOOL_TEXT_CAP);
    expect(out).toMatch(/cut; \d+ more characters/);
    expect(capText("abcdefghij".repeat(10), 60).length).toBeLessThanOrEqual(60);
  });
});

describe("checkArgs (against the tool's own schema in tools.ts)", () => {
  const spec = (name: string) => toolByName(name)!;

  it("accepts the arguments the schema allows", () => {
    expect(checkArgs(spec("system_info"), { topic: "disk" })).toEqual({ ok: true, args: { topic: "disk" } });
    expect(checkArgs(spec("list_windows"), {})).toEqual({ ok: true, args: {} });
    expect(checkArgs(spec("read_screen"), {})).toEqual({ ok: true, args: {} });
  });

  it("refuses a missing required argument, an unknown one, a wrong type or a value off the list", () => {
    expect(checkArgs(spec("find_files"), {}).ok).toBe(false);
    expect(checkArgs(spec("find_files"), { query: "essay", extra: 1 }).ok).toBe(false);
    expect(checkArgs(spec("find_files"), { query: 5 }).ok).toBe(false);
    expect(checkArgs(spec("system_info"), { topic: "serial_number" }).ok).toBe(false);
    expect(checkArgs(spec("list_windows"), null).ok).toBe(false);
    expect(checkArgs(spec("list_windows"), ["x"]).ok).toBe(false);
  });

  it("checks integer ranges and booleans", () => {
    expect(checkArgs(spec("set_volume"), { level: 50, mute: false }).ok).toBe(true);
    expect(checkArgs(spec("set_volume"), { level: 101 }).ok).toBe(false);
    expect(checkArgs(spec("set_volume"), { level: 5.5 }).ok).toBe(false);
    expect(checkArgs(spec("set_volume"), { mute: "yes" }).ok).toBe(false);
  });

  it("fails closed on a schema type it does not know: the value is refused, never waved through", () => {
    const odd: ToolSpec = {
      name: "odd",
      description: "test only",
      risk: "read",
      params: { type: "object", properties: { n: { type: "number" }, o: { type: "object" }, a: { type: "array" }, none: {} }, required: [], additionalProperties: false },
    };
    expect(checkArgs(odd, { n: 1.5 }).ok).toBe(false);
    expect(checkArgs(odd, { o: { x: 1 } }).ok).toBe(false);
    expect(checkArgs(odd, { a: [1] }).ok).toBe(false);
    expect(checkArgs(odd, { none: "anything" }).ok).toBe(false);
    expect(checkArgs(odd, {}).ok).toBe(true);
  });

  it("names the problem in words the model can act on", () => {
    const r = checkArgs(spec("find_files"), {});
    expect(r.ok === false && r.reason).toContain("query");
  });
});

describe("formatWindows", () => {
  it("lists windows front first with app, title, screen and state", () => {
    const text = formatWindows(
      [
        win({ hwnd: 1, process: "chrome", title: "Inbox", foreground: true }),
        win({ hwnd: 2, process: "notepad", title: "notes.txt", rect: rect(2000, 100), minimized: true }),
        win({ hwnd: 3, process: "Taskmgr", title: "Task Manager", elevated: true }),
      ],
      screens,
    );
    const lines = text.split("\n");
    expect(lines[0]).toBe("3 open windows, front first:");
    expect(lines[1]).toBe('1. chrome: "Inbox" (screen 1, in front)');
    expect(lines[2]).toBe('2. notepad: "notes.txt" (screen 2, minimized)');
    expect(lines[3]).toBe('3. Taskmgr: "Task Manager" (screen 1, admin window: can\'t be read or controlled)');
  });

  it("says so when nothing is open", () => {
    expect(formatWindows([], screens)).toBe("No open windows.");
  });

  it("keeps each window on one line whatever its title holds", () => {
    expect(formatWindows([win({ title: "a\nb\tc" })], screens).split("\n")).toHaveLength(2);
  });
});

describe("pickWindow", () => {
  const wins = [
    win({ hwnd: 1, process: "Code", title: "readTools.ts - jev-launcher", foreground: true }),
    win({ hwnd: 2, process: "chrome", title: "Gmail - Inbox" }),
    win({ hwnd: 3, process: "Taskmgr", title: "Task Manager", elevated: true }),
  ];

  it("takes the front window when no words are given", () => {
    expect(pickWindow(wins, "")).toEqual({ ok: true, window: wins[0] });
    expect(pickWindow(wins, "   ")).toEqual({ ok: true, window: wins[0] });
  });

  it("falls back to the top window that is not minimized when none is in front (the launcher's own pill was)", () => {
    const behind = [win({ hwnd: 5, minimized: true }), win({ hwnd: 6, title: "Paint" })];
    expect(pickWindow(behind, "")).toEqual({ ok: true, window: behind[1] });
  });

  it("matches every word against the app and the title, ignoring case", () => {
    expect(pickWindow(wins, "gmail")).toEqual({ ok: true, window: wins[1] });
    expect(pickWindow(wins, "Chrome inbox")).toEqual({ ok: true, window: wins[1] });
  });

  it("refuses an admin window and says when nothing matches", () => {
    const admin = pickWindow(wins, "task manager");
    expect(admin.ok === false && admin.reason).toMatch(/admin/);
    const none = pickWindow(wins, "spotify");
    expect(none.ok === false && none.reason).toMatch(/no open window/i);
    expect(pickWindow([], "").ok).toBe(false);
  });
});

describe("formatScreen", () => {
  const scan = (elements: UiElement[], truncated = false): ScanReply => ({ window: win({ process: "notepad", title: "notes.txt - Notepad" }), elements, truncated, ms: 12 });

  it("gives the window, then one 'type: name' line per element", () => {
    const text = formatScreen(scan([el("Button", "Save"), el("Edit", "", { editable: true }), el("Edit", "Password", { editable: true, password: true }), el("Hyperlink", "Help", { enabled: false })]));
    expect(text.split("\n")).toEqual([
      'Window: notepad "notes.txt - Notepad" (4 named things)',
      "Button: Save",
      "Edit: (no name) (text field)",
      "Edit: Password (password field)",
      "Hyperlink: Help (disabled)",
    ]);
  });

  it("says when the window has nothing named, and when the list was cut", () => {
    expect(formatScreen(scan([]))).toContain("nothing named");
    expect(formatScreen(scan([el("Button", "OK")], true))).toContain("more not shown");
  });
});

describe("matchApps", () => {
  const entries = Object.values(E);

  it("finds the launcher's entries whose names match, best first", () => {
    expect(matchApps("discord", entries)[0]).toBe(E.discord);
    expect(matchApps("gmail", entries)[0]).toBe(E.gmail);
    expect(matchApps("rl", entries)[0]).toBe(E.rocket);
  });

  it("returns nothing for a name nothing resembles, or an empty name", () => {
    expect(matchApps("zzqxv", entries)).toEqual([]);
    expect(matchApps("  ", entries)).toEqual([]);
  });

  it("lists a history page only when its title and site hold every word asked for, not for the site's name alone", () => {
    // Made-up pages: these lines reach the phone and, with a Claude key, the cloud.
    const page = (title: string, url: string, saved?: true): Entry => ({ id: `page:${title}`, kind: "page", label: `Page: ${title}`, launch: { type: "page", sources: [{ profileDir: "Default", url }], ...(saved ? { saved } : {}) } });
    const titled = page("Lease demo notes", "https://notes.example/a");
    const sited = page("Lease portal", "https://demo.example/");
    const half = page("Lease prices", "https://prices.example/");
    const kept = page("Lease calculator", "https://calc.example/", true);
    const found = matchApps("the lease demo page", [half, titled, sited, kept]);
    expect(found).not.toContain(half);
    expect(matchApps("lease demo", [titled])).toEqual([titled]);
    expect(matchApps("example", [titled, sited, half])).toEqual([]);
    expect(matchApps("lease", [half, kept])).toEqual(expect.arrayContaining([half, kept]));
    expect(matchApps("lease calculater", [kept])).toEqual([kept]);
  });

  it("formats each as its kind and name", () => {
    expect(formatApps([E.discord, E.gmail])).toBe("2 matches:\napp: Discord\nwebsite: Gmail");
    expect(formatApps([])).toBe("Nothing the launcher knows matches that name.");
  });
});

describe("formatFiles", () => {
  it("gives full paths (what read_file takes), marking folders", () => {
    expect(formatFiles([{ path: "C:\\Users\\a\\Documents\\Essay.docx", folder: false }, { path: "C:\\Users\\a\\Essays", folder: true }])).toBe(
      "2 found, newest first:\nC:\\Users\\a\\Documents\\Essay.docx\nC:\\Users\\a\\Essays (folder)",
    );
    expect(formatFiles([])).toBe("No files or folders with those words in their names.");
  });
});

describe("readKind (what read_file may open)", () => {
  it("reads text files and Word, Excel, PowerPoint and OpenDocument files", () => {
    expect(readKind("C:\\Users\\a\\notes.txt")).toEqual({ ok: true, kind: "text" });
    expect(readKind("D:\\x\\README.md")).toEqual({ ok: true, kind: "text" });
    expect(readKind("C:\\a\\data.CSV")).toEqual({ ok: true, kind: "text" });
    expect(readKind("C:\\a\\Essay.docx")).toEqual({ ok: true, kind: "docx" });
    expect(readKind("C:\\a\\Budget.xlsx")).toEqual({ ok: true, kind: "xlsx" });
    expect(readKind("C:\\a\\Deck.pptx")).toEqual({ ok: true, kind: "pptx" });
    expect(readKind("C:\\a\\Essay.odt")).toEqual({ ok: true, kind: "odf" });
  });

  it("says PDFs and old Office files can't be read yet", () => {
    const pdf = readKind("C:\\a\\scan.pdf");
    expect(pdf.ok === false && pdf.reason).toMatch(/PDF/);
    const doc = readKind("C:\\a\\old.doc");
    expect(doc.ok === false && doc.reason).toMatch(/older Office/);
  });

  it("refuses programs, scripts, settings and anything without a known document type", () => {
    for (const p of ["C:\\a\\setup.exe", "C:\\a\\run.ps1", "C:\\a\\.env", "C:\\a\\secrets.json", "C:\\a\\id_rsa", "C:\\a\\x.docm", "C:\\a\\noext"]) {
      expect(readKind(p).ok, p).toBe(false);
    }
  });

  it("refuses network paths, relative paths, streams, '..', trailing dots and AppData", () => {
    for (const p of [
      "\\\\server\\share\\a.txt",
      "notes.txt",
      "C:notes.txt",
      "C:\\a\\notes.txt:secret",
      "C:\\a\\..\\b\\notes.txt",
      "C:\\a\\notes.txt.",
      "C:\\Users\\a\\AppData\\Roaming\\app\\notes.txt",
      "\\\\?\\C:\\a\\notes.txt",
    ]) {
      expect(readKind(p).ok, p).toBe(false);
    }
  });
});

describe("decodeText", () => {
  it("reads UTF-8 with or without a BOM, and UTF-16 with a BOM", () => {
    expect(decodeText(Buffer.from("héllo", "utf8"))).toBe("héllo");
    expect(decodeText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("hi", "utf8")]))).toBe("hi");
    expect(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hi", "utf16le")]))).toBe("hi");
    const be = Buffer.from("hi", "utf16le").swap16();
    expect(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe("hi");
  });

  it("is null for something that is not text (zero bytes without a UTF-16 mark)", () => {
    expect(decodeText(Buffer.from([0x4d, 0x5a, 0x00, 0x00, 0x90]))).toBeNull();
  });
});

describe("system facts", () => {
  const GB = 1024 ** 3;

  it("disk: free and total per drive, in GB", () => {
    expect(formatDisk([{ name: "C:\\", kind: "fixed", total: 476 * GB, free: 119 * GB }, { name: "E:\\", kind: "removable", total: 64 * GB, free: 32 * GB }])).toBe(
      "Disk space:\nC: 119.0 GB free of 476.0 GB (25% free)\nE: 32.0 GB free of 64.0 GB (50% free) (removable)",
    );
    expect(formatDisk([])).toBe("Disk space: no drives found.");
  });

  it("memory: in use, total and free", () => {
    expect(formatMemory(32 * GB, 22 * GB)).toBe("Memory: 10.0 GB of 32.0 GB in use (31%), 22.0 GB free.");
  });

  it("battery: none, charging, or time left", () => {
    expect(formatBattery({ present: false, percent: null, charging: false, plugged: true, minutes: null })).toBe("Battery: none (this PC runs on mains power).");
    expect(formatBattery({ present: true, percent: 84, charging: true, plugged: true, minutes: null })).toBe("Battery: 84%, plugged in, charging.");
    expect(formatBattery({ present: true, percent: 50, charging: false, plugged: false, minutes: 190 })).toBe("Battery: 50%, on battery, about 3 h 10 min left.");
    expect(formatBattery({ present: true, percent: null, charging: false, plugged: null, minutes: null })).toBe("Battery: level unknown.");
  });

  it("cpu: load between two samples of the cores' times", () => {
    const t = (busy: number, idle: number) => ({ user: busy, nice: 0, sys: 0, irq: 0, idle });
    expect(cpuLoadPercent([t(100, 900), t(100, 900)], [t(150, 1850), t(400, 1600)])).toBe(18);
    expect(cpuLoadPercent([t(0, 0)], [t(0, 0)])).toBe(0);
  });

  it("network: real adapters first, whether the PC looks connected", () => {
    const text = formatNetwork([
      { name: "vEthernet (WSL)", kind: "ethernet", up: true, virtual: true },
      { name: "Wi-Fi", kind: "wifi", up: true, virtual: false },
      { name: "Ethernet", kind: "ethernet", up: false, virtual: false },
    ]);
    expect(text).toBe("Network: connected (Wi-Fi).\nWi-Fi (wifi): up\nEthernet (wired): down\nvEthernet (WSL) (virtual): up");
    expect(formatNetwork([{ name: "Ethernet", kind: "ethernet", up: false, virtual: false }])).toMatch(/^Network: not connected/);
  });

  it("volume: level and mute, or no device", () => {
    expect(formatVolume({ level: 40, muted: false })).toBe("Volume: 40%.");
    expect(formatVolume({ level: 40, muted: true })).toBe("Volume: 40%, muted.");
    expect(formatVolume(null)).toBe("Volume: no sound output device.");
  });

  it("time: day, date and time in the PC's time zone", () => {
    expect(formatTime(new Date("2026-11-13T00:07:00Z"), "America/Toronto")).toBe("Time: Thursday, November 12, 2026 at 7:07 PM (America/Toronto).");
  });

  it("running apps: one line per app with its window count, from the window list", () => {
    const text = formatRunningApps([win({ process: "chrome" }), win({ process: "chrome" }), win({ process: "Code" })]);
    expect(text).toBe("Running apps (with open windows): chrome (2 windows), Code.");
    expect(formatRunningApps([])).toBe("Running apps: none with open windows.");
  });
});
