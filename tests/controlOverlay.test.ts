import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../src/core/log";

// overlay.ts drives Electron directly; this stands in for the few parts it touches.
type PermissionRequest = (contents: unknown, permission: string, callback: (granted: boolean) => void, details: Record<string, unknown>) => void;
type PermissionCheck = (contents: unknown, permission: string, origin: string, details: Record<string, unknown>) => boolean;
const fake = vi.hoisted(() => ({
  windows: [] as FakeWindow[],
  partitions: [] as string[],
  handler: null as ((request: { url: string }) => Promise<Response>) | null,
  beforeRequest: null as ((details: { url: string }, callback: (r: { cancel?: boolean }) => void) => void) | null,
  permissionRequest: null as PermissionRequest | null,
  permissionCheck: null as PermissionCheck | null,
  loaded: [] as string[],
}));
interface FakeWindow {
  options: Record<string, unknown>;
  webContents: { send: ReturnType<typeof vi.fn>; ipc: { on: ReturnType<typeof vi.fn> }; emit(event: string, ...args: unknown[]): boolean; isDestroyed(): boolean };
  destroyed: boolean;
  ignoreMouse: boolean | null;
  shown: boolean;
  emit(event: string, ...args: unknown[]): boolean;
}

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeContents extends EventEmitter {
    ipc = { on: vi.fn() };
    send = vi.fn();
    isDestroyed = (): boolean => false;
  }
  class BrowserWindow extends EventEmitter {
    webContents = new FakeContents();
    destroyed = false;
    ignoreMouse: boolean | null = null;
    shown = false;
    constructor(public options: Record<string, unknown>) {
      super();
      fake.windows.push(this as unknown as FakeWindow);
    }
    loadURL = (url: string): Promise<void> => {
      fake.loaded.push(url);
      return Promise.resolve();
    };
    isDestroyed = (): boolean => this.destroyed;
    destroy(): void {
      this.destroyed = true;
      this.emit("closed");
    }
    setAlwaysOnTop(): void {}
    setIgnoreMouseEvents(ignore: boolean): void {
      this.ignoreMouse = ignore;
    }
    showInactive(): void {
      this.shown = true;
    }
  }
  const ses = {
    protocol: {
      isProtocolHandled: () => fake.handler !== null,
      handle: (_scheme: string, h: (request: { url: string }) => Promise<Response>) => void (fake.handler = h),
    },
    webRequest: { onBeforeRequest: (h: typeof fake.beforeRequest) => void (fake.beforeRequest = h) },
    setPermissionRequestHandler: (h: PermissionRequest) => void (fake.permissionRequest = h),
    setPermissionCheckHandler: (h: PermissionCheck) => void (fake.permissionCheck = h),
  };
  return {
    BrowserWindow,
    session: {
      fromPartition: (name: string) => {
        fake.partitions.push(name);
        return ses;
      },
    },
  };
});

import { controlOverlayPort, CONTROL_PARTITION, type ControlOverlayRole } from "../src/control/overlay";

const BOUNDS = { x: -1920, y: 0, width: 1920, height: 1080 };
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function setup(role: ControlOverlayRole = "audio", pageRoot = "C:\\app\\dist\\gaze", profileDir = "C:\\Users\\casey") {
  const events: { level: string; event: string; data: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data = {}) => events.push({ level: "info", event, data }),
    warn: (event, data = {}) => events.push({ level: "warn", event, data }),
    error: (event, data = {}) => events.push({ level: "error", event, data }),
  };
  const onFailed = vi.fn();
  const port = controlOverlayPort({ log, roots: { page: pageRoot }, profileDir, bounds: BOUNDS, role, onFailed });
  return { events, onFailed, port, win: fake.windows.at(-1)! };
}

beforeEach(() => {
  fake.windows.length = 0;
  fake.partitions.length = 0;
  fake.loaded.length = 0;
  fake.handler = null;
  fake.beforeRequest = null;
  fake.permissionRequest = null;
  fake.permissionCheck = null;
});

describe("controlOverlayPort: the window", () => {
  it("is a transparent, click-through, unfocusable, sandboxed window on the given bounds in the control partition", () => {
    const s = setup();
    expect(fake.partitions).toEqual([CONTROL_PARTITION]);
    expect(CONTROL_PARTITION).toBe("control");
    expect(s.win.options).toMatchObject({ ...BOUNDS, frame: false, transparent: true, alwaysOnTop: true, focusable: false, skipTaskbar: true, show: false });
    expect(s.win.options.webPreferences).toMatchObject({ partition: "control", sandbox: true, contextIsolation: true, nodeIntegration: false });
    expect(String((s.win.options.webPreferences as { preload: string }).preload)).toMatch(/controlPreload\.js$/);
    expect(s.win.ignoreMouse).toBe(true);
  });

  it.each(["audio", "draw"] as const)("loads voice.html with its role (%s) and shows it without taking focus", async (role) => {
    const s = setup(role);
    await settle();
    expect(fake.loaded).toEqual([`gaze://app/voice.html?role=${role}`]);
    expect(s.win.shown).toBe(true);
  });

  it("closed by something else: reported as a failure", () => {
    const s = setup();
    s.win.emit("closed");
    expect(s.onFailed).toHaveBeenCalledWith("closed");
    expect(s.events.map((e) => e.event)).toContain("control_overlay_closed");
  });

  it("closed by voice control itself: not reported", () => {
    const s = setup();
    s.port.close();
    expect(s.win.destroyed).toBe(true);
    expect(s.onFailed).not.toHaveBeenCalled();
    expect(s.events.map((e) => e.event)).not.toContain("control_overlay_closed");
  });

  it("a crashed or hung page is reported", () => {
    const s = setup();
    s.win.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 7 });
    s.win.webContents.emit("unresponsive");
    expect(s.onFailed).toHaveBeenCalledWith("render process gone: crashed");
    expect(s.onFailed).toHaveBeenCalledWith("unresponsive");
    expect(s.events.find((e) => e.event === "control_overlay_gone")?.data).toEqual({ reason: "crashed", exitCode: 7 });
  });

  it("sends to and listens on this window's page only, and stops sending once it is gone", () => {
    const s = setup();
    s.port.send("control:draw", { pill: null, speaking: false, cue: null, badges: [], banner: null });
    expect(s.win.webContents.send).toHaveBeenCalledWith("control:draw", { pill: null, speaking: false, cue: null, badges: [], banner: null });
    const listener = vi.fn();
    s.port.on("control:ready", listener);
    expect(s.win.webContents.ipc.on).toHaveBeenCalledWith("control:ready", expect.any(Function));
    const [, handler] = s.win.webContents.ipc.on.mock.calls[0] as [string, (event: unknown, raw: unknown) => void];
    handler({}, { any: "thing" });
    expect(listener).toHaveBeenCalledWith({ any: "thing" });
    s.win.webContents.isDestroyed = () => true;
    s.port.send("control:init", { mic: true });
    expect(s.win.webContents.send).toHaveBeenCalledTimes(1);
  });
});

describe("controlOverlayPort: what the session lets through", () => {
  it("cancels every request but its own scheme, blob: and data:, logging only the host", () => {
    const s = setup();
    const verdict = (url: string): boolean => {
      let cancelled = false;
      fake.beforeRequest!({ url }, (r) => void (cancelled = r.cancel === true));
      return cancelled;
    };
    expect(verdict("gaze://app/voice.js")).toBe(false);
    expect(verdict("blob:gaze://app/0b7c5f1e")).toBe(false);
    expect(verdict("data:text/plain;base64,aGk=")).toBe(false);
    expect(verdict("https://example.com/path?secret=1")).toBe(true);
    expect(verdict("http://127.0.0.1:11434/api/chat")).toBe(true);
    expect(verdict("file:///C:/Windows/win.ini")).toBe(true);
    const blocked = s.events.filter((e) => e.event === "network_blocked");
    expect(blocked).toHaveLength(3);
    expect(blocked[0]!.data).toEqual({ host: "example.com", from: "control" });
    expect(JSON.stringify(s.events)).not.toContain("secret");
  });

  it("gives the microphone, and only the microphone, to the audio page", () => {
    const audio = setup("audio");
    const audioContents = audio.win.webContents;
    const granted = (contents: unknown, permission: string, mediaTypes?: string[]): boolean => {
      let result = false;
      fake.permissionRequest!(contents, permission, (g) => void (result = g), mediaTypes ? { mediaTypes } : {});
      return result;
    };
    expect(granted(audioContents, "media", ["audio"])).toBe(true);
    expect(granted(audioContents, "media", ["video"])).toBe(false);
    expect(granted(audioContents, "media", ["audio", "video"])).toBe(false);
    expect(granted(audioContents, "media")).toBe(false);
    expect(granted(audioContents, "geolocation", ["audio"])).toBe(false);
    expect(granted({}, "media", ["audio"])).toBe(false);
    expect(fake.permissionCheck!(audioContents, "media", "gaze://app", { mediaType: "audio" })).toBe(true);
    expect(fake.permissionCheck!(audioContents, "media", "gaze://app", { mediaType: "video" })).toBe(false);
    expect(fake.permissionCheck!(audioContents, "media", "gaze://app", {})).toBe(false);
    expect(fake.permissionCheck!(null, "media", "gaze://app", { mediaType: "audio" })).toBe(false);
  });

  it("a draw page created later does not take the microphone away from the audio page, and never has it itself", () => {
    const audio = setup("audio");
    const draw = setup("draw");
    const check = (contents: unknown): boolean => fake.permissionCheck!(contents, "media", "gaze://app", { mediaType: "audio" });
    expect(check(audio.win.webContents)).toBe(true);
    expect(check(draw.win.webContents)).toBe(false);
  });

  it("a draw page created first is denied, not left to Electron's allow-all default", () => {
    const draw = setup("draw");
    expect(fake.permissionCheck!(draw.win.webContents, "media", "gaze://app", { mediaType: "audio" })).toBe(false);
    let granted = true;
    fake.permissionRequest!(draw.win.webContents, "media", (g) => void (granted = g), { mediaTypes: ["audio"] });
    expect(granted).toBe(false);
  });

  it("closing the audio page ends its permission", () => {
    const audio = setup("audio");
    const contents = audio.win.webContents;
    audio.port.close();
    expect(fake.permissionCheck!(contents, "media", "gaze://app", { mediaType: "audio" })).toBe(false);
  });
});

describe("controlOverlayPort: serving the page's files", () => {
  it("serves a file of the page folder with its content type", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "jl-control-"));
    writeFileSync(path.join(root, "voice.js"), "// page");
    setup("audio", root);
    const res = await fake.handler!({ url: "gaze://app/voice.js" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/javascript");
    expect(await res.text()).toBe("// page");
  });

  it("refuses the gaze pages' wasm and model folders, subfolders and traversal", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "jl-control-"));
    mkdirSync(path.join(root, "wasm"));
    writeFileSync(path.join(root, "wasm", "x.wasm"), "x");
    const s = setup("audio", root);
    for (const url of ["gaze://app/wasm/x.wasm", "gaze://app/model/face_landmarker.task", "gaze://app/../x", "https://example.com/voice.js"]) {
      expect((await fake.handler!({ url })).status).toBe(404);
    }
    expect(s.events.filter((e) => e.event === "control_file_refused")).toHaveLength(4);
  });

  it("a missing file is logged by its name only, never the folder under the user's profile", async () => {
    const profile = mkdtempSync(path.join(os.tmpdir(), "jl-control-"));
    const page = path.join(profile, "AppData", "jev-launcher", "gaze");
    const s = setup("audio", page, profile);
    const res = await fake.handler!({ url: "gaze://app/voice.js" });
    expect(res.status).toBe(404);
    const [missing] = s.events.filter((e) => e.event === "control_file_missing");
    expect(missing!.data.file).toBe("voice.js");
    expect(String(missing!.data.error)).toContain("ENOENT");
    expect(JSON.stringify(s.events).toLowerCase()).not.toContain(JSON.stringify(profile).slice(1, -1).toLowerCase());
    expect(JSON.stringify(s.events)).not.toContain(path.basename(profile));
  });
});
