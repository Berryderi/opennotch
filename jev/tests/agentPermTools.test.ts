import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { UserFolders } from "../src/core/agent/actPaths";
import { TOOL_TEXT_CAP } from "../src/core/agent/readTools";
import type { FileOpReply, InputReply, WindowInfo } from "../src/core/control/helper";
import type { Logger } from "../src/core/log";
import { agentPermTools, COMMAND_TIMEOUT_MS, type AgentPermHelper, type CommandRun } from "../src/control/agentPermTools";

// Jev's file tools take only full Windows paths (C:\...) into the Windows user folders, and these tests make junctions
// and Zone.Identifier marks: the ones that touch those folders on disk run on Windows only (the Windows run before each merge covers them).
const notWindows = process.platform !== "win32";

// Real folders under the repo's ignored out/ folder (the system temp folder is inside AppData, which is refused).
const OUT = path.join(__dirname, "..", "out");
let base = "";
let folders: UserFolders;
let docs = "";

beforeAll(() => {
  mkdirSync(OUT, { recursive: true });
  base = mkdtempSync(path.join(OUT, "agent-perm-"));
  const make = (name: string) => {
    const p = path.join(base, name);
    mkdirSync(p, { recursive: true });
    return p;
  };
  docs = make("Documents");
  folders = { desktop: make("Desktop"), documents: docs, downloads: make("Downloads"), pictures: make("Documents\\Sub\\Pictures"), music: make("Music"), videos: make("Videos") };
  writeFileSync(path.join(docs, "notes.txt"), "hello");
  writeFileSync(path.join(docs, "keep.txt"), "keep");
  mkdirSync(path.join(docs, "Projects"));
  writeFileSync(path.join(docs, "Projects", "a.txt"), "a");
  mkdirSync(path.join(base, "elsewhere"));
  writeFileSync(path.join(base, "elsewhere", "secret.txt"), "s");
  symlinkSync(path.join(base, "elsewhere"), path.join(docs, "Linked"), "junction");
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

const rect = { x: 0, y: 0, w: 800, h: 600 };
const win = (hwnd: number, process: string, title: string, over: Partial<WindowInfo> = {}): WindowInfo => ({ hwnd, pid: hwnd, process, title, rect, minimized: false, maximized: false, elevated: false, foreground: false, ...over });

class FakeHelper implements AgentPermHelper {
  wins: WindowInfo[] = [win(1, "chrome", "Gmail - Google Chrome", { foreground: true }), win(2, "chrome", "YouTube - Google Chrome"), win(3, "notepad", "notes.txt - Notepad"), win(4, "regedit", "Registry Editor", { elevated: true })];
  closes: number[] = [];
  closeReply: InputReply = { ok: true };
  /** Whether a window really goes away when asked to close (an unsaved one asks first). */
  closesForReal = true;
  recycled: string[] = [];
  recycleReply: FileOpReply | null = null;
  moved: [string, string][] = [];
  moveReply: FileOpReply | null = null;
  isElevated: boolean | Error = false;
  windows = async (): Promise<WindowInfo[]> => this.wins;
  windowOp = async (hwnd: number): Promise<InputReply> => {
    this.closes.push(hwnd);
    if (this.closeReply.ok && this.closesForReal) this.wins = this.wins.filter((w) => w.hwnd !== hwnd);
    return this.closeReply;
  };
  recycle = async (p: string): Promise<FileOpReply> => {
    this.recycled.push(p);
    if (this.recycleReply) return this.recycleReply;
    rmSync(p, { recursive: true });
    return { ok: true };
  };
  move = async (from: string, to: string): Promise<FileOpReply> => {
    this.moved.push([from, to]);
    if (this.moveReply) return this.moveReply;
    renameSync(from, to);
    return { ok: true };
  };
  elevated = async (): Promise<boolean> => {
    if (this.isElevated instanceof Error) throw this.isElevated;
    return this.isElevated;
  };
}

function setup() {
  const helper = new FakeHelper();
  const logged: { event: string; data: Record<string, unknown> }[] = [];
  const push = (event: string, data: Record<string, unknown> = {}) => void logged.push({ event, data });
  const log: Logger = { info: push, warn: push, error: push };
  const commands: string[] = [];
  let next: CommandRun = { kind: "done", code: 0, stdout: "Thursday, November 12, 2026 8:30:00 PM\r\n", stderr: "" };
  const runCommand = async (command: string): Promise<CommandRun> => {
    commands.push(command);
    return next;
  };
  const run = agentPermTools({ helper, folders: () => folders, log, runCommand, wait: async () => {}, nowMs: () => 0 });
  return { helper, logged, commands, run, answer: (r: CommandRun) => void (next = r) };
}

describe("agentPermTools: only its own tools", () => {
  it("refuses other tools and unknown names, and calls nothing", async () => {
    const { helper, commands, run } = setup();
    expect(await run("click", { target: "x" })).toEqual({ ok: false, reason: "click is not a permanent tool." });
    expect(await run("format_disk", {})).toEqual({ ok: false, reason: "There is no tool by that name." });
    expect(await run("move_file", { path: "x" })).toEqual({ ok: false, reason: 'move_file needs "to".' });
    expect(helper.closes.length + helper.recycled.length + helper.moved.length + commands.length).toBe(0);
  });
});

describe("close_window: only the window the owner was shown (follow-up 5.3)", () => {
  const NOTEPAD = { window: "notepad" };
  const shown = { hwnd: 3, title: "notes.txt - Notepad" };

  it("closes the handed-over window by its handle, and reads back that it is gone", async () => {
    const { helper, run } = setup();
    run.windowToClose({ name: "close_window", args: NOTEPAD }, shown);
    expect(await run("close_window", NOTEPAD)).toEqual({ ok: true, text: 'Closed notepad "notes.txt - Notepad".' });
    expect(helper.closes).toEqual([3]);
  });

  it("says so when the window is still open afterwards (it may be asking to save)", async () => {
    const { helper, run } = setup();
    helper.closesForReal = false;
    run.windowToClose({ name: "close_window", args: NOTEPAD }, shown);
    const r = await run("close_window", NOTEPAD);
    expect(r.ok && r.text).toContain("still open");
  });

  it("closes nothing without a handed-over window, whatever the words", async () => {
    const { helper, run } = setup();
    for (const args of [{}, { window: "" }, NOTEPAD, { window: "chrome" }, { window: "registry" }]) {
      const r = await run("close_window", args);
      expect(!r.ok && r.reason, JSON.stringify(args)).toMatch(/no window was shown|close_window needs|must be text/);
    }
    expect(helper.closes).toEqual([]);
  });

  it("refuses when the handle is gone, the title changed, the window is an admin one, or the hand-over was for another call", async () => {
    const cases: [string, (h: FakeHelper) => void, Record<string, unknown>][] = [
      ["gone", (h) => void (h.wins = h.wins.filter((w) => w.hwnd !== 3)), NOTEPAD],
      ["retitled", (h) => void (h.wins = h.wins.map((w) => (w.hwnd === 3 ? { ...w, title: "secret.txt - Notepad" } : w))), NOTEPAD],
      ["admin", (h) => void (h.wins = h.wins.map((w) => (w.hwnd === 3 ? { ...w, elevated: true } : w))), NOTEPAD],
      ["other call", () => {}, { window: "notes" }],
    ];
    for (const [why, change, args] of cases) {
      const { helper, run } = setup();
      run.windowToClose({ name: "close_window", args: NOTEPAD }, shown);
      change(helper);
      expect((await run("close_window", args)).ok, why).toBe(false);
      expect(helper.closes, why).toEqual([]);
    }
  });

  it("a hand-over counts once", async () => {
    const { helper, run } = setup();
    helper.closesForReal = false;
    run.windowToClose({ name: "close_window", args: NOTEPAD }, shown);
    expect((await run("close_window", NOTEPAD)).ok).toBe(true);
    expect((await run("close_window", NOTEPAD)).ok).toBe(false);
    expect(helper.closes).toEqual([3]);
  });

  it("a refusal from the helper comes back in plain words", async () => {
    const { helper, run } = setup();
    helper.closeReply = { ok: false, reason: "elevated" };
    run.windowToClose({ name: "close_window", args: NOTEPAD }, shown);
    expect(await run("close_window", NOTEPAD)).toEqual({ ok: false, reason: "That is an admin window: it can't be closed from here." });
  });
});

describe("delete_to_recycle_bin", () => {
  it.skipIf(notWindows)("sends one file inside the user's folders to the Recycle Bin and checks it is gone", async () => {
    const { helper, run } = setup();
    const p = path.join(docs, "notes.txt");
    expect(await run("delete_to_recycle_bin", { path: p })).toEqual({ ok: true, text: `Moved ${p} to the Recycle Bin: it can be restored from there.` });
    expect(helper.recycled).toEqual([p]);
    expect(existsSync(p)).toBe(false);
  });

  const refusals: [string, () => string, string][] = [
    ["a path outside the user's folders", () => path.join(base, "elsewhere", "secret.txt"), "inside your"],
    ["a path through a junction", () => path.join(docs, "Linked", "secret.txt"), "link"],
    ["the junction itself", () => path.join(docs, "Linked"), "link"],
    ["the Documents folder itself", () => docs, "folder itself"],
    ["a folder that holds another of the user's folders", () => path.join(docs, "Sub"), "holds your Pictures"],
    ["a missing file", () => path.join(docs, "nope.txt"), "No such"],
    ["a wildcard", () => path.join(docs, "*.txt"), "wildcard"],
    ["a parent step", () => `${docs}\\Projects\\..\\keep.txt`, ".."],
    ["an 8.3 name", () => `${docs}\\PROJEC~1\\a.txt`, "8.3"],
    ["a UNC path", () => "\\\\localhost\\C$\\x.txt", "Network"],
    ["a drive root", () => "C:\\", "inside your"],
  ];
  // These rows build their paths from the on-disk folders, so they need Windows (see notWindows).
  const WINDOWS_ONLY_ROWS = new Set(["a path outside the user's folders", "a path through a junction", "the junction itself", "the Documents folder itself", "a folder that holds another of the user's folders", "a missing file", "a parent step", "an 8.3 name"]);
  for (const [what, p, word] of refusals) {
    it.skipIf(notWindows && WINDOWS_ONLY_ROWS.has(what))(`refuses ${what}, sending nothing`, async () => {
      const { helper, run } = setup();
      const r = await run("delete_to_recycle_bin", { path: p() });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain(word);
      expect(helper.recycled).toEqual([]);
    });
  }

  it.skipIf(notWindows)("refuses rather than deletes when the drive's Recycle Bin can't take it", async () => {
    const { helper, run } = setup();
    helper.recycleReply = { ok: false, reason: "nobin" };
    const r = await run("delete_to_recycle_bin", { path: path.join(docs, "keep.txt") });
    expect(!r.ok && r.reason).toContain("Not deleted");
    helper.recycleReply = { ok: false, reason: "toobig" };
    const big = await run("delete_to_recycle_bin", { path: path.join(docs, "keep.txt") });
    expect(!big.ok && big.reason).toContain("too big");
    expect(existsSync(path.join(docs, "keep.txt"))).toBe(true);
  });
});

describe.skipIf(notWindows)("move_file", () => {
  // Eval 2026-11-29 (m-shot-school): a relative path is refused, naming the full path it most likely means.
  it("refuses a path without its drive, naming the full path inside the user's folders, and moves nothing", async () => {
    const { helper, run } = setup();
    const from = path.join(docs, "notes.txt");
    expect(await run("move_file", { path: from, to: "Projects\\notes.txt" })).toEqual({ ok: false, reason: `"Projects\\notes.txt" is not a full path. Inside your folders that is ${path.join(docs, "Projects", "notes.txt")}: call again with that full path.` });
    expect(await run("move_file", { path: "Documents\\notes.txt", to: path.join(docs, "n2.txt") })).toEqual({ ok: false, reason: `"Documents\\notes.txt" is not a full path. Inside your folders that is ${from}: call again with that full path.` });
    expect(helper.moved).toEqual([]);
  });

  it("moves inside the user's folders and reads back where it is", async () => {
    const { helper, run } = setup();
    writeFileSync(path.join(docs, "move-me.txt"), "m");
    const from = path.join(docs, "move-me.txt");
    const to = path.join(folders.downloads, "moved.txt");
    expect(await run("move_file", { path: from, to })).toEqual({ ok: true, text: `Moved ${from} to ${to}.` });
    expect(helper.moved).toEqual([[from, to]]);
  });

  it("allows a rename that changes only the case", async () => {
    const { helper, run } = setup();
    writeFileSync(path.join(docs, "case.txt"), "c");
    const r = await run("move_file", { path: path.join(docs, "case.txt"), to: path.join(docs, "CASE.txt") });
    expect(r.ok).toBe(true);
    expect(helper.moved).toHaveLength(1);
  });

  const refusals: [string, () => [string, string], string][] = [
    ["a target that exists", () => [path.join(docs, "keep.txt"), path.join(docs, "Projects", "a.txt")], "already there"],
    ["a target outside the user's folders", () => [path.join(docs, "keep.txt"), path.join(base, "elsewhere", "k.txt")], "inside your"],
    ["a target through a junction", () => [path.join(docs, "keep.txt"), path.join(docs, "Linked", "k.txt")], "link"],
    ["a target in a missing folder", () => [path.join(docs, "keep.txt"), path.join(docs, "Nope", "k.txt")], "No such folder"],
    ["a source outside", () => [path.join(base, "elsewhere", "secret.txt"), path.join(docs, "s.txt")], "inside your"],
    ["a folder into itself", () => [path.join(docs, "Projects"), path.join(docs, "Projects", "Inner")], "into itself"],
    ["a user folder itself", () => [docs, path.join(folders.downloads, "Docs")], "folder itself"],
    ["the same path", () => [path.join(docs, "keep.txt"), path.join(docs, "keep.txt")], "same"],
  ];
  for (const [what, paths, word] of refusals) {
    it(`refuses ${what}, moving nothing`, async () => {
      const { helper, run } = setup();
      const [from, to] = paths();
      const r = await run("move_file", { path: from, to });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain(word);
      expect(helper.moved).toEqual([]);
    });
  }

  it("the helper's own no-overwrite refusal comes back in plain words", async () => {
    const { helper, run } = setup();
    helper.moveReply = { ok: false, reason: "exists" };
    const r = await run("move_file", { path: path.join(docs, "keep.txt"), to: path.join(docs, "keep2.txt") });
    expect(!r.ok && r.reason).toContain("nothing is ever replaced");
  });
});

describe("run_command", () => {
  it("runs the command as given and answers its exit code and output", async () => {
    const { commands, run } = setup();
    const r = await run("run_command", { command: "Get-Date", why: "the time" });
    expect(r).toEqual({ ok: true, text: "Exit code 0. Output:\nThursday, November 12, 2026 8:30:00 PM" });
    expect(commands).toEqual(["Get-Date"]);
  });

  it("refuses what the rules refuse, before anything runs", async () => {
    const { commands, run } = setup();
    for (const command of ["Set-MpPreference -DisableRealtimeMonitoring $true", "powershell -enc AAAA", "Start-Process cmd -Verb RunAs", "net user x /add", "a\nb", ""]) {
      expect((await run("run_command", { command, why: "x" })).ok, command).toBe(false);
    }
    expect(commands).toEqual([]);
  });

  it("refuses every command while the launcher runs as administrator, or when that can't be checked", async () => {
    const { helper, commands, run } = setup();
    helper.isElevated = true;
    expect(await run("run_command", { command: "Get-Date", why: "x" })).toEqual({ ok: false, reason: "The launcher is running as administrator, so commands are refused." });
    helper.isElevated = new Error("helper gone");
    expect((await run("run_command", { command: "Get-Date", why: "x" })).ok).toBe(false);
    expect(commands).toEqual([]);
  });

  it("reports a time-out, a failed start and errors in plain words", async () => {
    const { run, answer } = setup();
    answer({ kind: "timeout", stdout: "partial", stderr: "" });
    const t = await run("run_command", { command: "Start-Sleep 99", why: "x" });
    expect(t.ok && t.text).toContain(`Stopped after ${COMMAND_TIMEOUT_MS / 1000} s`);
    // taskkill /T ends the processes still under the command, not one it launched to run on its own.
    expect(t.ok && t.text).toContain("may still be running");
    expect(t.ok && t.text).not.toContain("everything it started");
    answer({ kind: "failed" });
    expect(await run("run_command", { command: "Get-Date", why: "x" })).toEqual({ ok: false, reason: "PowerShell could not be started." });
    answer({ kind: "done", code: 1, stdout: "", stderr: "Get-Thing : not recognized" });
    const e = await run("run_command", { command: "Get-Thing", why: "x" });
    expect(e.ok && e.text).toBe("Exit code 1. Errors:\nGet-Thing : not recognized");
    answer({ kind: "done", code: 0, stdout: "", stderr: "" });
    expect(await run("run_command", { command: "Get-Date", why: "x" })).toEqual({ ok: true, text: "Exit code 0, no output." });
  });

  it("cuts long output to the tool text cap", async () => {
    const { run, answer } = setup();
    answer({ kind: "done", code: 0, stdout: "x".repeat(TOOL_TEXT_CAP * 3), stderr: "" });
    const r = await run("run_command", { command: "Get-Date", why: "x" });
    expect(r.ok && r.text.length).toBeLessThanOrEqual(TOOL_TEXT_CAP);
  });

  it("logs the outcome and the time only: never the command, its reason or its output", async () => {
    const { run, logged, answer } = setup();
    answer({ kind: "done", code: 0, stdout: "secret output", stderr: "" });
    await run("run_command", { command: "Get-Content secret-file.txt", why: "secret reason" });
    await run("run_command", { command: "Set-MpPreference secret", why: "x" });
    expect(JSON.stringify(logged)).not.toContain("secret");
    expect(logged.filter((l) => l.event === "agent_command").map((l) => l.data)).toEqual([
      { outcome: "ok", ms: 0 },
      { outcome: "refused", ms: 0 },
    ]);
  });
});

describe("nothing reaches the log but names, outcomes and times", () => {
  it("keeps paths and titles out of the log", async () => {
    const { run, logged } = setup();
    await run("delete_to_recycle_bin", { path: path.join(docs, "Projects", "a.txt") });
    run.windowToClose({ name: "close_window", args: { window: "notepad" } }, { hwnd: 3, title: "notes.txt - Notepad" });
    await run("close_window", { window: "notepad" });
    await run("move_file", { path: path.join(docs, "keep.txt"), to: path.join(docs, "zz.txt") });
    const all = JSON.stringify(logged);
    expect(all).not.toContain("a.txt");
    expect(all).not.toContain("notepad");
    expect(all).not.toContain("zz.txt");
    expect(logged.filter((l) => l.event === "agent_perm").map((l) => l.data.tool)).toEqual(["delete_to_recycle_bin", "close_window", "move_file"]);
  });
});
