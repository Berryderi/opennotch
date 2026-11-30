import { execFileSync, spawn as spawnChild } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { UserFolders } from "../src/core/agent/actPaths";
import { ControlHelper, CONTROL_HELPER_START_TIMEOUT_MS, CONTROL_SCAN_TIMEOUT_MS } from "../src/core/control/helper";
import type { HelperProcess } from "../src/core/helperClient";
import { nullLogger } from "../src/core/log";
import { spawnHelperProcess } from "../src/core/screen/helperProcess";
import { agentActTools } from "../src/control/agentActTools";
import { agentPermTools, runPowerShell } from "../src/control/agentPermTools";

const SCRIPT = path.join(__dirname, "..", "resources", "control-helper.ps1");
const POWERSHELL = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const timers = {
  after: (ms: number, fn: () => void) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

/** A short PowerShell read; arguments go in through the environment, never into the command text. */
function ps(command: string, env: Record<string, string> = {}): string {
  return execFileSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", command], { env: { ...process.env, ...env }, windowsHide: true, encoding: "utf8" }).trim();
}

// Small, announced changes on the real PC (brief "Live checks"): the volume is set to the level just read; theme and
// brightness are only read; files live only in a throwaway jev-agent-test-<random> folder under Documents, sent to
// the Recycle Bin at the end; commands are Get-Date and a Start-Sleep that is ended; the only window closed is a
// Notepad this test opens itself (skipped when any Notepad is already open). Prints shapes and timings, never names
// read from the PC beyond the test's own. Run with JEV_AGENT_HANDS_LIVE=1.
describe.skipIf(process.platform !== "win32" || !process.env.JEV_AGENT_HANDS_LIVE)("PC agent hands on this PC (small live checks)", () => {
  let helper: ControlHelper;
  let folders: UserFolders;
  let testDir = "";
  const tag = `jev-agent-test-${randomBytes(4).toString("hex")}`;
  const noExecutor = { run: async () => ({ ok: false as const, reason: "helper" }) };
  const act = () => agentActTools({ executor: noExecutor, helper, screens: () => [], folders: () => folders, log: nullLogger });
  const perm = () => agentPermTools({ helper, folders: () => folders, log: nullLogger });
  const timed = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
    const t = Date.now();
    const r = await fn();
    console.log(`${label}: ${Date.now() - t} ms`);
    return r;
  };

  beforeAll(async () => {
    const spawn = (): HelperProcess => spawnHelperProcess(SCRIPT, process.pid, nullLogger, "C:\\Users\\nobody", "control_helper");
    helper = new ControlHelper(spawn, nullLogger, { onExit: () => {} }, timers, { timeoutMs: 10_000, scanTimeoutMs: CONTROL_SCAN_TIMEOUT_MS, startTimeoutMs: CONTROL_HELPER_START_TIMEOUT_MS });
    await helper.start();
    const [desktop, documents, downloads, pictures, music, videos] = ps(
      "'Desktop','MyDocuments','UserProfile','MyPictures','MyMusic','MyVideos' | % { [Environment]::GetFolderPath($_) }",
    ).split(/\r?\n/);
    folders = { desktop: desktop!, documents: documents!, downloads: path.join(downloads!, "Downloads"), pictures: pictures!, music: music!, videos: videos! };
    testDir = path.join(folders.documents, tag);
  }, CONTROL_HELPER_START_TIMEOUT_MS + 10_000);

  afterAll(async () => {
    // The throwaway folder goes to the Recycle Bin if a test failed before doing it.
    if (testDir && existsSync(testDir)) await helper.recycle(testDir).catch(() => undefined);
    helper.stop();
  });

  it("is not elevated, and reads the theme and brightness without changing them", async () => {
    expect(await helper.elevated()).toBe(false);
    const theme = await timed("theme read", () => helper.theme(null));
    console.log(`theme: apps ${theme.apps}, system ${theme.system}`);
    const level = await timed("brightness read", () => helper.brightness(null));
    console.log(`brightness: ${level === null ? "not settable from Windows" : `${level}%`}`);
  });

  it("sets the volume to the level it just read (no audible change) and reads it back", async () => {
    const before = await helper.sysinfo("volume");
    if (before.topic !== "volume" || before.volume === null) return console.log("no speakers: skipped");
    const r = await timed("set_volume", () => act()("set_volume", { level: before.volume!.level }));
    expect(r).toEqual({ ok: true, text: `Volume is now ${before.volume.level}%${before.volume.muted ? ", muted" : ""}.` });
  });

  it("makes, lists, moves and recycles inside a throwaway folder, and the file is really in the Recycle Bin", async () => {
    expect(await timed("make_folder", () => act()("make_folder", { name: tag, place: "documents" }))).toEqual({ ok: true, text: `Made the folder "${tag}" in Documents.` });
    const file = path.join(testDir, `${tag}-a.txt`);
    writeFileSync(file, "throwaway");
    writeFileSync(path.join(testDir, "keep.txt"), "x");
    const listed = await timed("list_folder", () => act()("list_folder", { folder: testDir }));
    expect(listed.ok && listed.text.split("\n")[0]).toContain(`2 items in ${testDir}`);
    const moved = path.join(testDir, `${tag}-b.txt`);
    expect(await timed("move_file", () => perm()("move_file", { path: file, to: moved }))).toEqual({ ok: true, text: `Moved ${file} to ${moved}.` });
    const over = await perm()("move_file", { path: moved, to: path.join(testDir, "keep.txt") });
    expect(over.ok).toBe(false);
    expect(existsSync(moved)).toBe(true);
    expect(await timed("delete_to_recycle_bin", () => perm()("delete_to_recycle_bin", { path: moved }))).toEqual({ ok: true, text: `Moved ${moved} to the Recycle Bin: it can be restored from there.` });
    const inBin = ps("@((New-Object -ComObject Shell.Application).Namespace(10).Items() | Where-Object { $_.Name -like ($env:JEV_TAG + '-b*') }).Count", { JEV_TAG: tag });
    expect(inBin).toBe("1");
    const folderGone = await timed("delete folder", () => perm()("delete_to_recycle_bin", { path: testDir }));
    expect(folderGone.ok).toBe(true);
    expect(existsSync(testDir)).toBe(false);
  });

  it("runs Get-Date as the user, and ends a command and its children at the time limit", async () => {
    const date = await timed("run_command Get-Date", () => perm()("run_command", { command: "Get-Date -Format o", why: "the time" }));
    expect(date.ok && date.text).toMatch(/^Exit code 0\. Output:\n\d{4}-\d{2}-\d{2}T/);
    const marker = `jevsleep${randomBytes(3).toString("hex")}`;
    const started = Date.now();
    // A child process of its own (a second PowerShell) must be ended with it.
    const r = await runPowerShell(`Start-Process -NoNewWindow -Wait powershell -ArgumentList '-NoProfile','-Command','Start-Sleep 60; ${marker}'`, 3000);
    console.log(`timeout returned after ${Date.now() - started} ms`);
    expect(r.kind).toBe("timeout");
    const left = ps("@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like ('*Start-Sleep 60; ' + $env:JEV_MARK + '*') -and $_.ProcessId -ne $PID }).Count", { JEV_MARK: marker });
    expect(left).toBe("0");
  }, 30_000);

  it("closes only a Notepad it opened itself", async () => {
    if ((await helper.windows()).some((w) => w.process.toLowerCase() === "notepad")) return console.log("a Notepad is already open: close check skipped");
    const file = path.join(folders.documents, `${tag}-close.txt`);
    writeFileSync(file, "");
    try {
      spawnChild("notepad.exe", [file], { detached: true, stdio: "ignore", windowsHide: false }).unref();
      let found = false;
      for (let i = 0; i < 40 && !found; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        found = (await helper.windows()).some((w) => w.title.includes(tag));
      }
      expect(found).toBe(true);
      const mine = (await helper.windows()).find((w) => w.title.includes(tag))!;
      const runner = perm();
      const args = { window: `${tag}-close` };
      runner.windowToClose({ name: "close_window", args }, { hwnd: mine.hwnd, title: mine.title });
      const r = await timed("close_window", () => runner("close_window", args));
      expect(r.ok && r.text).toMatch(/^Closed notepad/i);
    } finally {
      await helper.recycle(file).catch(() => undefined);
    }
  }, 30_000);
});
