import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TOOL_TEXT_CAP, type ToolResult, type ToolRunner } from "../src/core/agent/readTools";
import { buildCatalog } from "../src/core/catalog";
import { defaultConfig } from "../src/core/config";
import { CONTROL_HELPER_START_TIMEOUT_MS, CONTROL_HELPER_TIMEOUT_MS, CONTROL_SCAN_TIMEOUT_MS, ControlHelper } from "../src/core/control/helper";
import type { HelperProcess } from "../src/core/helperClient";
import { nullLogger } from "../src/core/log";
import type { Entry } from "../src/core/types";
import { agentReadTools } from "../src/control/agentReadTools";
import { spawnHelperProcess } from "../src/core/screen/helperProcess";

const SCRIPT = path.join(__dirname, "..", "resources", "control-helper.ps1");
const timers = {
  after: (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** Shape only: never the text itself (it is what is on this PC). */
function shape(r: ToolResult, ms: number): string {
  return r.ok ? `ok, ${r.text.length} chars, ${r.text.split("\n").length} lines, ${ms} ms` : `refused (${r.reason.length}-char reason), ${ms} ms`;
}

// The read tools on this PC, for real: the control helper, Windows Search, the disk, the installed-apps catalog (no
// browser). Reads only; prints counts, sizes and timings, never what was read. Run with JEV_AGENT_READ_LIVE=1.
describe.skipIf(process.platform !== "win32" || !process.env.JEV_AGENT_READ_LIVE)("PC agent read tools on this PC (reads only; prints shapes)", () => {
  let helper: ControlHelper;
  let run: ToolRunner;
  let entries: readonly Entry[] = [];

  beforeAll(async () => {
    const spawn = (): HelperProcess => spawnHelperProcess(SCRIPT, process.pid, nullLogger, "C:\\Users\\nobody", "control_helper");
    helper = new ControlHelper(spawn, nullLogger, { onExit: () => {} }, timers, {
      timeoutMs: CONTROL_HELPER_TIMEOUT_MS,
      scanTimeoutMs: CONTROL_SCAN_TIMEOUT_MS,
      startTimeoutMs: CONTROL_HELPER_START_TIMEOUT_MS,
    });
    const started = Date.now();
    await helper.start();
    console.log(`helper start: ${Date.now() - started} ms`);
    const catalogStarted = Date.now();
    entries = (await buildCatalog(defaultConfig("win32"), nullLogger, null)).entries;
    console.log(`catalog (installed apps, no browser): ${entries.length} entries, ${Date.now() - catalogStarted} ms`);
    run = agentReadTools({ helper, apps: async () => entries, screens: () => [], log: nullLogger });
  }, 60_000);

  afterAll(() => helper?.stop());

  async function timed(name: string, args: unknown): Promise<ToolResult> {
    const started = Date.now();
    const r = await run(name, args);
    console.log(`${name} ${JSON.stringify(Object.keys(args as object))}: ${shape(r, Date.now() - started)}`);
    if (r.ok) expect(r.text.length).toBeLessThanOrEqual(TOOL_TEXT_CAP);
    return r;
  }

  it("system_info, each topic and all", async () => {
    for (const topic of ["time", "disk", "memory", "cpu", "battery", "network", "volume", "running_apps", "all"]) {
      const r = await timed("system_info", { topic });
      expect(r.ok, topic).toBe(true);
    }
  }, 30_000);

  it("list_windows and read_screen of the front window", async () => {
    expect((await timed("list_windows", {})).ok).toBe(true);
    const screen = await timed("read_screen", {});
    // A PC can have only an admin window in front: then a refusal is the right answer.
    expect(typeof screen.ok).toBe("boolean");
  }, 30_000);

  it("find_apps for a common app", async () => {
    expect((await timed("find_apps", { query: "notepad" })).ok).toBe(true);
  });

  it("find_files, then read_file on the first file of each readable type it finds", async () => {
    const firstOfType = new Map<string, string>();
    for (const query of ["essay", "notes", "report", "readme", "resume", "budget", "presentation", "assignment"]) {
      const r = await timed("find_files", { query });
      if (!r.ok) continue;
      for (const line of r.text.split("\n").slice(1)) {
        const ext = /\.(docx|xlsx|pptx|txt|md|csv|odt)$/i.exec(line)?.[1]?.toLowerCase();
        if (ext && !firstOfType.has(ext)) firstOfType.set(ext, line);
      }
    }
    console.log(`readable types found: ${[...firstOfType.keys()].join(", ") || "none"}`);
    for (const [ext, path] of firstOfType) {
      console.log(`read_file .${ext}:`);
      const r = await timed("read_file", { path });
      expect(typeof r.ok).toBe("boolean");
    }
  }, 60_000);
});
