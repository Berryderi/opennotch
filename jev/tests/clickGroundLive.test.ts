// Item 3 (2026-11-25): clicking by name in real apps. Opens its own Notepad (on a throwaway file), Calculator (only
// when none is running) and a File Explorer window on a throwaway folder, scans each with the control helper, and
// grounds each spoken target the way the voice controller does: name match first, then the local model (only with
// JEV_CLICK_AI=1, at most JEV_CLICK_AI_MAX calls). No click is sent: a hit is the element the click would go to.
// Closes exactly the windows it opened. Run with JEV_CLICK_LIVE=1. JEV_CLICK_OUT: write the result lines there.
// JEV_CLICK_DUMP: write the Notepad and Calculator element lists there (Explorer's are never written or printed: its
// navigation pane shows the owner's own folder names).
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OllamaBrain, ollamaUrlAllowed } from "../src/core/control/brain";
import { groundWithBrain, matchByName, type GroundResult } from "../src/core/control/ground";
import { ControlHelper, CONTROL_HELPER_START_TIMEOUT_MS, CONTROL_SCAN_TIMEOUT_MS, type UiElement, type WindowInfo } from "../src/core/control/helper";
import type { HelperProcess } from "../src/core/helperClient";
import { spawnDetached } from "../src/core/launch";
import { nullLogger } from "../src/core/log";
import { spawnHelperProcess } from "../src/core/screen/helperProcess";
import { CLICK_TARGETS, type ClickTarget } from "./clickTargets";

const SCRIPT = path.join(__dirname, "..", "resources", "control-helper.ps1");
const CALCULATOR_APP = "shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
const PORT = Number(process.env.JEV_OLLAMA_PORT ?? 11434);
const MODEL = process.env.JEV_OLLAMA_MODEL ?? "qwen3:8b";
const AI = Boolean(process.env.JEV_CLICK_AI);
const AI_MAX = Number(process.env.JEV_CLICK_AI_MAX ?? 8);
const WAIT_MS = 10_000;
const POLL_MS = 250;
const timers = {
  after: (ms: number, fn: () => void) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Explorer element kinds whose names are the app's own (ribbon, command bar), not the owner's folders. */
const TOOLBAR_TYPES: ReadonlySet<string> = new Set(["Button", "SplitButton", "MenuItem", "TabItem", "Edit"]);

describe.skipIf(process.platform !== "win32" || !process.env.JEV_CLICK_LIVE)("clicking by name in real windows (live)", () => {
  let helper: ControlHelper;
  const tag = `jev-click-test-${randomBytes(4).toString("hex")}`;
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

  beforeAll(async () => {
    const spawn = (): HelperProcess => spawnHelperProcess(SCRIPT, process.pid, nullLogger, "C:\\Users\\nobody", "control_helper");
    helper = new ControlHelper(spawn, nullLogger, { onExit: () => {} }, timers, { timeoutMs: 10_000, scanTimeoutMs: CONTROL_SCAN_TIMEOUT_MS, startTimeoutMs: CONTROL_HELPER_START_TIMEOUT_MS });
    await helper.start();
    mkdirSync(dir);
    writeFileSync(path.join(dir, `${tag}.txt`), "");
    writeFileSync(path.join(dir, "alpha notes.txt"), "");
    mkdirSync(path.join(dir, "Beta folder"));
  }, CONTROL_HELPER_START_TIMEOUT_MS + 10_000);

  afterAll(async () => {
    for (const hwnd of mine) await helper.windowOp(hwnd, "close").catch(() => undefined);
    await sleep(1500);
    rmSync(dir, { recursive: true, force: true });
    helper.stop();
  });

  it("grounds each named target; prints hit/miss", async () => {
    const before = await helper.windows();
    const calcRunning = before.some((w) => /calculator/i.test(w.title));
    // Windows 11 Notepad opens a file as a tab in a Notepad already open, and closing "our" window would close the
    // owner's: Notepad is skipped while one is open.
    const notepadRunning = before.some((w) => w.process.toLowerCase() === "notepad");
    const opened: Record<ClickTarget["app"], WindowInfo | null> = { notepad: null, calculator: null, explorer: null };
    if (!notepadRunning) {
      spawnDetached({ file: "notepad.exe", args: [path.join(dir, `${tag}.txt`)] }, () => {});
      opened.notepad = await waitFor((w) => w.title.includes(tag) && w.process.toLowerCase() === "notepad");
    }
    if (!calcRunning) {
      spawnDetached({ file: "explorer.exe", args: [CALCULATOR_APP] }, () => {});
      opened.calculator = await waitFor((w) => w.process.toLowerCase() === "calculatorapp" || (w.process.toLowerCase() === "applicationframehost" && /calculator/i.test(w.title)));
    }
    spawnDetached({ file: "explorer.exe", args: [dir] }, () => {});
    opened.explorer = await waitFor((w) => w.process.toLowerCase() === "explorer" && w.title.includes(tag));
    for (const w of Object.values(opened)) if (w) mine.push(w.hwnd);
    await sleep(1500); // let each window finish drawing

    const scans: Partial<Record<ClickTarget["app"], UiElement[]>> = {};
    for (const app of ["notepad", "calculator", "explorer"] as const) {
      const w = opened[app];
      if (!w) continue;
      await helper.focus(w.hwnd);
      await sleep(400);
      scans[app] = (await helper.scan(w.hwnd)).elements;
    }
    if (process.env.JEV_CLICK_DUMP) writeFileSync(process.env.JEV_CLICK_DUMP, JSON.stringify({ notepad: scans.notepad ?? [], calculator: scans.calculator ?? [] }, null, 1));

    const guarded = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!ollamaUrlAllowed(url, PORT)) throw new Error("blocked url");
      return fetch(url, init);
    }) as typeof fetch;
    const brain = AI ? new OllamaBrain({ port: PORT, model: MODEL, fetch: guarded, timeoutMs: 30_000, log: nullLogger, now: () => Date.now() }) : null;
    let aiCalls = 0;
    let hits = 0;
    let total = 0;
    const lines: string[] = [];
    for (const t of CLICK_TARGETS) {
      const elements = scans[t.app];
      if (!elements) {
        lines.push(`SKIP ${t.app} "${t.say}" (window not opened)`);
        continue;
      }
      total += 1;
      let got: GroundResult = matchByName(t.say, elements);
      let by = "name";
      if (got.kind === "none" && brain && aiCalls < AI_MAX) {
        aiCalls += 1;
        got = await groundWithBrain(t.say, elements, brain);
        by = "ai";
      }
      const picked = got.kind === "one" ? [elements[got.index]!] : got.kind === "many" ? got.indexes.map((i) => elements[i]!) : [];
      // "many" counts as a hit only when the wanted element is among the numbered choices (the user then says one).
      const hit = picked.some((e) => t.want.test(e.name));
      if (hit) hits += 1;
      // Explorer names are printed only when they are this test's own (the throwaway files and the ribbon).
      const shown = picked.map((e) => (t.app !== "explorer" || e.name.includes("alpha") || e.name.includes("Beta") || TOOLBAR_TYPES.has(e.type) ? `${e.type}:${e.name}` : `${e.type}:<hidden>`));
      lines.push(`${hit ? "HIT " : "MISS"} ${t.app} "${t.say}" -> ${got.kind}${got.kind === "none" ? "" : ` by ${by}`} [${shown.slice(0, 4).join(" | ")}]`);
    }
    if (AI) await fetch(`http://127.0.0.1:${PORT}/api/generate`, { method: "POST", body: JSON.stringify({ model: MODEL, keep_alive: 0 }) }).catch(() => undefined);
    lines.push(`total ${hits}/${total} hit; model calls ${aiCalls}`);
    console.log(lines.join("\n"));
    if (process.env.JEV_CLICK_OUT) writeFileSync(process.env.JEV_CLICK_OUT, `${lines.join("\n")}\n`);
    expect(total).toBeGreaterThanOrEqual(notepadRunning ? 18 : 20);
  }, 180_000);
});
