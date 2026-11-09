// Aim test v2's windows: one normal, focusable, frameless window per display showing real buttons. Not always-on-top,
// so the click-through cursor overlays (ring, cue, pill) stay above them. Same partition and gaze:// scheme as the
// overlays, whose request filter (set by the tracker, created first) covers these too.
import path from "node:path";
import { BrowserWindow, type Rectangle } from "electron";
import type { AimMainToPage, AimPageToMain } from "../core/gaze/aim2";
import { GAZE_HOST, GAZE_SCHEME, type GazeRoots } from "../core/gaze/overlayRules";
import type { Logger } from "../core/log";
import { GAZE_PARTITION, gazeSession } from "./overlay";

/** controller.ts's OverlayPort is not generic in this branch yet; the same shape, typed for the aim test's channels. */
export interface AimPort<Out, In> {
  send<K extends keyof Out>(channel: K, payload: Out[K]): void;
  on(channel: keyof In, listener: (raw: unknown) => void): void;
  close(): void;
}

const AIM_URL = `${GAZE_SCHEME}://${GAZE_HOST}/aim.html`;

export interface AimWindowOptions {
  log: Logger;
  roots: GazeRoots;
  profileDir: string;
  bounds: Rectangle;
  /** The page didn't load, its renderer crashed, or the window was closed (Alt+F4) without `close()`. */
  onFailed(error: string): void;
}

export function aimWindowPort({ log, roots, profileDir, bounds, onFailed }: AimWindowOptions): AimPort<AimMainToPage, AimPageToMain> {
  gazeSession(roots, profileDir, log);
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    fullscreenable: false,
    webPreferences: {
      partition: GAZE_PARTITION,
      preload: path.join(__dirname, "gazeAimPreload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  const contents = win.webContents;
  let closing = false;
  contents.on("render-process-gone", (_event, details) => {
    log.error("gaze_aim_window_gone", { reason: details.reason });
    onFailed(`render process gone: ${details.reason}`);
  });
  win.on("closed", () => {
    if (!closing) onFailed("closed");
  });
  win
    .loadURL(AIM_URL)
    .then(() => {
      if (!win.isDestroyed()) win.show();
    })
    .catch((err: unknown) => {
      log.error("gaze_aim_window_load_failed", { error: String(err) });
      onFailed(String(err));
    });
  return {
    send: (channel, payload) => {
      if (!contents.isDestroyed()) contents.send(String(channel), payload);
    },
    on: (channel, listener) => contents.ipc.on(String(channel), (_event, raw: unknown) => listener(raw)),
    close: () => {
      closing = true;
      if (!win.isDestroyed()) win.destroy();
    },
  };
}
