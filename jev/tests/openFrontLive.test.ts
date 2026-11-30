// Does a window the launcher opens come to the front when nobody touched the PC (voice only)? Windows lets a process
// take the foreground only in narrow cases (it received the last input, or the foreground process allows it), so a
// launch from a process that is not in front may stay behind. Launches go through spawnDetached, the way the app
// launches. Then the control helper's focus (SetForegroundWindow, with an Alt tap when refused) is tried on it.
// Opens only its own windows: a Notepad on a throwaway file, a File Explorer window on a throwaway folder, and
// Calculator only when no Calculator is running; it closes exactly those. Prints the PC's idle time (GetLastInputInfo)
// and, per launch, whether the new window was in front, the focus reply, and whether it was in front after.
// Run with JEV_FRONT_LIVE=1.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ControlHelper, CONTROL_HELPER_START_TIMEOUT_MS, CONTROL_SCAN_TIMEOUT_MS, type WindowInfo } from "../src/core/control/helper";
import type { HelperProcess } from "../src/core/helperClient";
import { spawnDetached } from "../src/core/launch";
import { nullLogger } from "../src/core/log";
import { spawnHelperProcess } from "../src/core/screen/helperProcess";

const SCRIPT = path.join(__dirname, "..", "resources", "control-helper.ps1");
const POWERSHELL = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const CALCULATOR_APP = "shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
const WAIT_MS = 8000;
const POLL_MS = 250;
const timers = {
  after: (ms: number, fn: () => void) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

const IDLE_SCRIPT = [
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices;",
  "public static class Idle { [StructLayout(LayoutKind.Sequential)] public struct L { public uint cb; public uint t; }",
  "[DllImport(\"user32.dll\")] static extern bool GetLastInputInfo(ref L l);",
  "public static uint Ms() { L l = new L(); l.cb = 8; GetLastInputInfo(ref l); return (uint)Environment.TickCount - l.t; } }';",
  "[Idle]::Ms()",
].join(" ");

/** Milliseconds since the last keyboard or mouse input on this PC. */
function idleMs(): number {
  // -EncodedCommand: the script's quotes reach PowerShell as written (UTF-16LE, base64).
  const encoded = Buffer.from(IDLE_SCRIPT, "utf16le").toString("base64");
  return Number(execFileSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { windowsHide: true, encoding: "utf8" }).trim());
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(process.platform !== "win32" || !process.env.JEV_FRONT_LIVE)("a window opened by the launcher, with no recent input (live)", () => {
  let helper: ControlHelper;
  const tag = `jev-front-test-${randomBytes(4).toString("hex")}`;
  const dir = path.join(os.tmpdir(), tag);
  const mine: number[] = [];

  async function waitFor(match: (w: WindowInfo) => boolean): Promise<WindowInfo | null> {
    for (let waited = 0; waited <= WAIT_MS; waited += POLL_MS) {
      const w = (await helper.windows()).find(match);
      if (w) return w;
      await sleep(POLL_MS);
    }
    return null;
  }
  const front = async () => (await helper.windows()).find((w) => w.foreground)?.hwnd ?? null;

  beforeAll(async () => {
    const spawn = (): HelperProcess => spawnHelperProcess(SCRIPT, process.pid, nullLogger, "C:\\Users\\nobody", "control_helper");
    helper = new ControlHelper(spawn, nullLogger, { onExit: () => {} }, timers, { timeoutMs: 10_000, scanTimeoutMs: CONTROL_SCAN_TIMEOUT_MS, startTimeoutMs: CONTROL_HELPER_START_TIMEOUT_MS });
    await helper.start();
    mkdirSync(dir);
    writeFileSync(path.join(dir, `${tag}.txt`), "");
  }, CONTROL_HELPER_START_TIMEOUT_MS + 10_000);

  afterAll(async () => {
    for (const hwnd of mine) await helper.windowOp(hwnd, "close").catch(() => undefined);
    await sleep(1000);
    rmSync(dir, { recursive: true, force: true });
    helper.stop();
  });

  it("reports what comes to the front, before and after the helper's focus", async () => {
    console.log(`idle before: ${idleMs()} ms`);
    const pad = await (async () => {
      spawnDetached({ file: "notepad.exe", args: [path.join(dir, `${tag}.txt`)] }, () => {});
      return waitFor((w) => w.title.includes(tag) && w.process.toLowerCase() === "notepad");
    })();
    expect(pad).not.toBeNull();
    mine.push(pad!.hwnd);
    console.log(`own notepad: in front after launch ${(await front()) === pad!.hwnd}; focus ${JSON.stringify(await helper.focus(pad!.hwnd))}; in front ${(await front()) === pad!.hwnd}`);

    const launches: { name: string; cmd: { file: string; args: string[] }; match: (w: WindowInfo) => boolean; skip?: boolean }[] = [
      { name: "File Explorer folder", cmd: { file: "explorer.exe", args: [dir] }, match: (w) => w.process.toLowerCase() === "explorer" && w.title.includes(tag) },
      {
        name: "Calculator",
        cmd: { file: "explorer.exe", args: [CALCULATOR_APP] },
        match: (w) => w.process.toLowerCase() === "calculatorapp" || (w.process.toLowerCase() === "applicationframehost" && /calculator/i.test(w.title)),
        skip: (await helper.windows()).some((w) => /calculator/i.test(w.title)),
      },
    ];
    for (const l of launches) {
      if (l.skip) {
        console.log(`${l.name}: skipped (one is already open)`);
        continue;
      }
      const before = await front();
      console.log(`${l.name}: idle ${idleMs()} ms at launch`);
      spawnDetached(l.cmd, () => {});
      const win = await waitFor(l.match);
      if (!win) {
        console.log(`${l.name}: no window within ${WAIT_MS} ms`);
        continue;
      }
      mine.push(win.hwnd);
      await sleep(1000); // let the app try to take the front itself
      const inFront = (await front()) === win.hwnd;
      const focus = await helper.focus(win.hwnd);
      console.log(`${l.name}: in front after launch ${inFront} (front before was own notepad: ${before === pad!.hwnd}); focus ${JSON.stringify(focus)}; in front after focus ${(await front()) === win.hwnd}`);
      // Put the own Notepad back in front for the next launch.
      await helper.focus(pad!.hwnd);
    }
    console.log(`idle after: ${idleMs()} ms`);
  }, 60_000);
});
