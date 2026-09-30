import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../src/core/log";

// overlay.ts drives Electron directly; this stands in for the few parts it touches.
const fake = vi.hoisted(() => ({
  windows: [] as { emit(event: string, ...args: unknown[]): boolean; destroyed: boolean }[],
  handler: null as ((request: { url: string }) => Promise<Response>) | null,
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeContents extends EventEmitter {
    ipc = new EventEmitter();
    isDestroyed = (): boolean => false;
    send(): void {}
  }
  class BrowserWindow extends EventEmitter {
    webContents = new FakeContents();
    destroyed = false;
    constructor() {
      super();
      fake.windows.push(this);
    }
    loadURL = (): Promise<void> => new Promise(() => {}); // Never loads: these tests are about the window itself.
    isDestroyed = (): boolean => this.destroyed;
    destroy(): void {
      this.destroyed = true;
      this.emit("closed");
    }
    setAlwaysOnTop(): void {}
    setIgnoreMouseEvents(): void {}
  }
  const ses = {
    protocol: {
      isProtocolHandled: () => fake.handler !== null,
      handle: (_scheme: string, h: (request: { url: string }) => Promise<Response>) => void (fake.handler = h),
    },
    webRequest: { onBeforeRequest: () => {} },
    setPermissionRequestHandler: () => {},
    setPermissionCheckHandler: () => {},
  };
  return {
    BrowserWindow,
    protocol: { registerSchemesAsPrivileged: () => {} },
    screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    session: { fromPartition: () => ses },
  };
});

import { createOverlay } from "../src/gaze/overlay";

function setup(profileDir = "C:\\Users\\casey", roots = { page: "C:\\app\\dist\\gaze", wasm: "C:\\app\\wasm", model: "C:\\app\\model" }) {
  const events: { level: string; event: string; data: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data = {}) => events.push({ level: "info", event, data }),
    warn: (event, data = {}) => events.push({ level: "warn", event, data }),
    error: (event, data = {}) => events.push({ level: "error", event, data }),
  };
  const onFailed = vi.fn();
  const handle = createOverlay({ log, roots, aimTest: true, profileDir, onFailed });
  return { events, onFailed, handle, win: fake.windows.at(-1)! };
}

beforeEach(() => {
  fake.windows.length = 0;
  fake.handler = null;
});

describe("createOverlay: the window going away", () => {
  it("closed by the user (Alt+F4 in the aim test, where it is focusable): reported as a failure", () => {
    const s = setup();
    s.win.emit("closed");
    expect(s.onFailed).toHaveBeenCalledWith("closed");
    expect(s.events.map((e) => e.event)).toContain("gaze_overlay_closed");
  });

  it("closed by gaze mode itself: not reported", () => {
    const s = setup();
    s.handle.close();
    expect(s.win.destroyed).toBe(true);
    expect(s.onFailed).not.toHaveBeenCalled();
    expect(s.events.map((e) => e.event)).not.toContain("gaze_overlay_closed");
  });
});

describe("createOverlay: serving the page's files", () => {
  it("a missing file is logged by its name only, never the folder under the user's profile", async () => {
    const profile = mkdtempSync(path.join(os.tmpdir(), "jl-overlay-"));
    const page = path.join(profile, "AppData", "jev-launcher", "gaze");
    const s = setup(profile, { page, wasm: page, model: page });
    const res = await fake.handler!({ url: "gaze://app/overlay.js" });
    expect(res.status).toBe(404);
    const [missing] = s.events.filter((e) => e.event === "gaze_file_missing");
    expect(missing!.data.file).toBe("overlay.js");
    expect(String(missing!.data.error)).toContain("ENOENT");
    expect(JSON.stringify(s.events).toLowerCase()).not.toContain(JSON.stringify(profile).slice(1, -1).toLowerCase());
    expect(JSON.stringify(s.events)).not.toContain(path.basename(profile));
  });
});
