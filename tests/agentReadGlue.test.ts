import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_READ_BYTES, TOOL_TEXT_CAP } from "../src/core/agent/readTools";
import type { FindReply, ScanReply, SysInfo, SysTopic, WindowInfo } from "../src/core/control/helper";
import type { ScreenInfo } from "../src/core/control/screens";
import { HelperError } from "../src/core/helperClient";
import type { Logger } from "../src/core/log";
import { agentReadTools, type AgentReadHelper } from "../src/control/agentReadTools";
import { E } from "./fixtures";

const GB = 1024 ** 3;
const rect = (x: number, y: number, w = 800, h = 600) => ({ x, y, w, h });
const screens: ScreenInfo[] = [{ number: 1, id: 1, primary: true, bounds: rect(0, 0, 1920, 1080), work: rect(0, 0, 1920, 1040) }];
const win = (over: Partial<WindowInfo>): WindowInfo => ({ hwnd: 1, pid: 10, process: "notepad", title: "notes.txt - Notepad", rect: rect(100, 100), minimized: false, maximized: false, elevated: false, foreground: false, ...over });

class FakeHelper implements AgentReadHelper {
  wins: WindowInfo[] = [win({ hwnd: 1, foreground: true }), win({ hwnd: 2, process: "chrome", title: "Gmail - Inbox" })];
  scans: number[] = [];
  found: FindReply = { ok: true, items: [{ path: "C:\\Users\\a\\Documents\\Essay.docx", folder: false }] };
  searched: string[][] = [];
  failTopic: SysTopic | null = null;
  windows = async (): Promise<WindowInfo[]> => this.wins;
  scan = async (hwnd: number): Promise<ScanReply> => {
    this.scans.push(hwnd);
    const window = this.wins.find((w) => w.hwnd === hwnd)!;
    return { window, elements: [{ type: "Button", name: "Save", rect: rect(0, 0, 10, 10), enabled: true, editable: false, password: false }], truncated: false, ms: 5 };
  };
  find = async (words: string[]): Promise<FindReply> => {
    this.searched.push(words);
    return this.found;
  };
  sysinfo = async (topic: SysTopic): Promise<SysInfo> => {
    if (topic === this.failTopic) throw new HelperError("timeout", undefined, "control helper");
    switch (topic) {
      case "disk":
        return { topic, drives: [{ name: "C:\\", kind: "fixed", total: 100 * GB, free: 40 * GB }] };
      case "battery":
        return { topic, battery: { present: false, percent: null, charging: false, plugged: true, minutes: null } };
      case "network":
        return { topic, adapters: [{ name: "Ethernet", kind: "ethernet", up: true, virtual: false }] };
      case "volume":
        return { topic, volume: { level: 30, muted: false } };
    }
  };
}

function setup() {
  const helper = new FakeHelper();
  const logged: { event: string; data: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data = {}) => logged.push({ event, data }),
    warn: (event, data = {}) => logged.push({ event, data }),
    error: (event, data = {}) => logged.push({ event, data }),
  };
  const run = agentReadTools({
    helper,
    apps: async () => Object.values(E),
    screens: () => screens,
    log,
    clock: () => new Date("2026-11-13T00:07:00Z"),
    timeZone: "America/Toronto",
    cpus: () => [{ user: 10, nice: 0, sys: 0, idle: 90, irq: 0 }],
    memory: () => ({ total: 32 * GB, free: 16 * GB }),
    wait: async () => {},
  });
  return { helper, logged, run };
}

describe("agentReadTools: the six read tools behind one call", () => {
  it("lists windows", async () => {
    const { run } = setup();
    const r = await run("list_windows", {});
    expect(r).toEqual({ ok: true, text: expect.stringContaining('1. notepad: "notes.txt - Notepad" (screen 1, in front)') });
  });

  it("reads the front window, or one named by title words", async () => {
    const { run, helper } = setup();
    expect(await run("read_screen", {})).toEqual({ ok: true, text: expect.stringContaining("Button: Save") });
    await run("read_screen", { window: "gmail" });
    expect(helper.scans).toEqual([1, 2]);
    expect((await run("read_screen", { window: "spotify" })).ok).toBe(false);
  });

  it("finds the launcher's apps by name", async () => {
    const { run } = setup();
    expect(await run("find_apps", { query: "discord" })).toEqual({ ok: true, text: expect.stringContaining("app: Discord") });
  });

  it("searches files by the naming words only", async () => {
    const { run, helper } = setup();
    expect(await run("find_files", { query: "my english essay file" })).toEqual({ ok: true, text: expect.stringContaining("C:\\Users\\a\\Documents\\Essay.docx") });
    expect(helper.searched).toEqual([["english", "essay"]]);
    expect((await run("find_files", { query: "my file" })).ok).toBe(false);
    helper.found = { ok: false, reason: "blocked" };
    const off = await run("find_files", { query: "essay" });
    expect(off.ok === false && off.reason).toMatch(/Windows Search/);
  });

  it("answers system facts by topic, and all of them at once", async () => {
    const { run } = setup();
    expect(await run("system_info", { topic: "disk" })).toEqual({ ok: true, text: "Disk space:\nC: 40.0 GB free of 100.0 GB (40% free)" });
    expect(await run("system_info", { topic: "memory" })).toEqual({ ok: true, text: "Memory: 16.0 GB of 32.0 GB in use (50%), 16.0 GB free." });
    expect(await run("system_info", { topic: "time" })).toEqual({ ok: true, text: "Time: Thursday, November 12, 2026 at 7:07 PM (America/Toronto)." });
    expect(await run("system_info", { topic: "cpu" })).toEqual({ ok: true, text: "CPU load: 0% (1 logical cores)." });
    const all = await run("system_info", { topic: "all" });
    for (const word of ["Time:", "Disk space:", "Memory:", "CPU load:", "Battery:", "Network:", "Volume:", "Running apps"]) expect(all.ok && all.text, word).toContain(word);
  });

  it("keeps going when one fact can't be read in 'all', and fails alone when it is the one asked", async () => {
    const { run, helper } = setup();
    helper.failTopic = "volume";
    const all = await run("system_info", { topic: "all" });
    expect(all.ok && all.text).toContain("Volume: couldn't be read.");
    const one = await run("system_info", { topic: "volume" });
    expect(one.ok === false && one.reason).toMatch(/too long/);
  });

  it("refuses bad arguments and tools that are not read tools, with a reason", async () => {
    const { run } = setup();
    expect((await run("system_info", { topic: "serial" })).ok).toBe(false);
    expect((await run("find_files", {})).ok).toBe(false);
    expect(await run("delete_to_recycle_bin", { path: "C:\\a.txt" })).toEqual({ ok: false, reason: "delete_to_recycle_bin is not a read tool." });
    expect((await run("format_disk", {})).ok).toBe(false);
  });

  it("logs the tool, whether it worked, the time and the size: never the arguments or what was read", async () => {
    const { run, logged } = setup();
    await run("find_files", { query: "secret plans" });
    await run("read_screen", { window: "gmail" });
    await run("no_such_tool_with_a_long_name", {});
    const text = JSON.stringify(logged);
    for (const leak of ["secret", "plans", "gmail", "Essay", "Save", "Inbox", "no_such_tool"]) expect(text, leak).not.toContain(leak);
    expect(logged[0]).toEqual({ event: "agent_read", data: { tool: "find_files", ok: true, ms: expect.any(Number), chars: expect.any(Number) } });
  });

  it("caps every result to the model's room", async () => {
    const { run, helper } = setup();
    helper.wins = Array.from({ length: 100 }, (_, i) => win({ hwnd: i + 1, title: "t".repeat(80) }));
    const r = await run("list_windows", {});
    expect(r.ok && r.text.length).toBeLessThanOrEqual(TOOL_TEXT_CAP);
  });
});

/** A zip with one deflated entry (no CRC: the reader does not check it). */
function oneEntryZip(name: string, content: string): Buffer {
  const raw = Buffer.from(content, "utf8");
  const data = deflateRawSync(raw);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + n.length, 12);
  end.writeUInt32LE(local.length + n.length + data.length, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

// The path rules are Windows paths. Files go in a folder under the repo's ignored out/ folder, not the system temp
// folder: that one is inside AppData, which read_file refuses on purpose.
describe.skipIf(process.platform !== "win32")("read_file on real files", () => {
  let dir: string;
  const at = (...parts: string[]) => path.join(dir, ...parts);

  beforeAll(() => {
    const outDir = path.join(__dirname, "..", "out");
    mkdirSync(outDir, { recursive: true });
    dir = mkdtempSync(path.join(outDir, "agent-read-test-"));
    writeFileSync(at("notes.txt"), "line one\r\n\r\n\r\n\r\nline two   \r\n");
    writeFileSync(at("big.txt"), Buffer.alloc(MAX_READ_BYTES + 1, 0x61));
    writeFileSync(at("long.md"), "word ".repeat(5000));
    writeFileSync(at("binary.txt"), Buffer.from([0x4d, 0x5a, 0x00, 0x00]));
    writeFileSync(at("Essay.docx"), oneEntryZip("word/document.xml", "<w:document><w:body><w:p><w:r><w:t>Hello essay</w:t></w:r></w:p></w:body></w:document>"));
    writeFileSync(at("fake.docx"), "not a zip");
    mkdirSync(at("real"));
    writeFileSync(at("real", "inside.txt"), "behind a junction");
    symlinkSync(at("real"), at("link"), "junction");
    mkdirSync(at("folder.txt"));
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads a text file, tidied, under its name", async () => {
    const r = await setup().run("read_file", { path: at("notes.txt") });
    expect(r).toEqual({ ok: true, text: "notes.txt (" + path.basename(dir) + "), 18 characters:\nline one\n\nline two" });
  });

  it("reads the text out of a Word file", async () => {
    const r = await setup().run("read_file", { path: at("Essay.docx") });
    expect(r.ok && r.text).toMatch(/Hello essay$/);
  });

  it("cuts a long file to fit and says so", async () => {
    const r = await setup().run("read_file", { path: at("long.md") });
    expect(r.ok && r.text.length).toBeLessThanOrEqual(TOOL_TEXT_CAP);
    expect(r.ok && r.text).toContain("cut;");
  });

  it("refuses a file over 2 MB before reading it, a binary file, a damaged document, a folder and a missing file", async () => {
    const { run } = setup();
    const reasons = await Promise.all(["big.txt", "binary.txt", "fake.docx", "folder.txt", "missing.txt"].map(async (f) => run("read_file", { path: at(f) })));
    expect(reasons.map((r) => r.ok)).toEqual([false, false, false, false, false]);
    expect(reasons[0]!.ok === false && reasons[0]!.reason).toMatch(/2 MB/);
  });

  it("does not follow a junction or link anywhere in the path", async () => {
    const r = await setup().run("read_file", { path: at("link", "inside.txt") });
    expect(r.ok === false && r.reason).toMatch(/link/);
  });

  it("refuses the system temp folder (inside AppData) and other types without touching the disk", async () => {
    const { run } = setup();
    expect((await run("read_file", { path: path.join(os.tmpdir(), "x.txt") })).ok).toBe(false);
    expect((await run("read_file", { path: at("setup.exe") })).ok).toBe(false);
  });
});
