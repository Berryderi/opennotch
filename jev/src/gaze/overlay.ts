import { readFile } from "node:fs/promises";
import path from "node:path";
import { BrowserWindow, protocol, screen, session, type Rectangle, type Session } from "electron";
import { FACE_MODEL } from "../core/gaze/models";
import { parseBlocked } from "../core/gaze/protocol";
import { scrubError } from "../core/screen/scrub";
import { GAZE_HOST, GAZE_SCHEME, gazeContentType, gazeFileFor, gazeMediaAllowed, gazeRequestAllowed, type GazeRoots } from "../core/gaze/overlayRules";
import type { Logger } from "../core/log";
import { hostOf } from "../core/netGuard";
import type { MainToPage, PageToMain } from "../core/gaze/protocol";
import type { OverlayPort } from "./controller";

/** Not "persist:": nothing about the overlay's session is written to disk. */
export const GAZE_PARTITION = "gaze";
const pageUrl = (page: string): string => `${GAZE_SCHEME}://${GAZE_HOST}/${page}`;
const FACE_MODEL_FILE = FACE_MODEL.files[0].name;
const HTTP_NOT_FOUND = 404;

/**
 * Makes `gaze://` a standard, secure scheme so the page gets a real origin, fetch() and wasm
 * streaming. Electron only accepts this before the app is ready, so main.ts calls it at module load.
 */
export function registerGazeScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: GAZE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
}

export interface OverlayOptions {
  log: Logger;
  roots: GazeRoots;
  /** Aim-test mode (task 9): focusable, focused and not click-through, so Space/Esc reach the page. */
  aimTest: boolean;
  /** The user's profile folder: the files served can sit under it, and it is never logged. */
  profileDir: string;
  /**
   * The page did not load, its renderer crashed or hung, or the window was closed by something other
   * than `close()`: gaze mode cannot work, so the caller turns it off.
   */
  onFailed?: (error: string) => void;
  /** Where the window goes, in DIP; the primary display when absent (icon mode). */
  bounds?: Rectangle;
  /** The page (and query) under gaze://app/; icon mode's "overlay.html" when absent. */
  page?: string;
  /** The preload in dist/; icon mode's "gazePreload.js" when absent. */
  preload?: string;
  /**
   * This window's page runs the camera, so the session's request filter and camera/microphone permission are
   * (re)set to name it. Default true. Cursor mode's draw overlays pass false: they use neither, the tracker's
   * filter already covers the shared session, and the tracker is always created first.
   */
  tracker?: boolean;
  /** The microphone may be used as well as the camera; icon mode's `!aimTest` when absent. */
  audio?: boolean;
}

export interface OverlayHandle {
  win: BrowserWindow;
  /** Destroying the window releases the camera and microphone. */
  close(): void;
}

/** Serves the page, MediaPipe's wasm and the face model from disk; anything `gazeFileFor` refuses is a 404. */
function serveGazeScheme(ses: Session, roots: GazeRoots, profileDir: string, log: Logger): void {
  // The partition's session outlives each overlay window, and handle() throws if the scheme already has one.
  if (ses.protocol.isProtocolHandled(GAZE_SCHEME)) return;
  ses.protocol.handle(GAZE_SCHEME, async (request) => {
    const file = gazeFileFor(request.url, roots, FACE_MODEL_FILE);
    if (!file) {
      log.warn("gaze_file_refused", { url: request.url });
      return new Response(null, { status: HTTP_NOT_FOUND });
    }
    try {
      return new Response(await readFile(file), { headers: { "content-type": gazeContentType(file) } });
    } catch (err) {
      // The file's own name is the app's (overlay.js, the pinned model); its folder can be under the profile.
      log.warn("gaze_file_missing", { file: path.basename(file), error: scrubError(String(err), file, profileDir) });
      return new Response(null, { status: HTTP_NOT_FOUND });
    }
  });
}

/**
 * Nothing leaves the PC: every request but the page's own scheme, blob: and data: is cancelled
 * (this is what stops MediaPipe's metrics POST to odml.pa.googleapis.com every 60 s). The camera
 * and microphone go to this overlay's webContents only (the camera alone when `audio` is false). Both
 * handlers are replaced on each call, so they always name the current window and mode.
 */
function lockDownSession(ses: Session, overlay: Electron.WebContents, audio: boolean, log: Logger): void {
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (gazeRequestAllowed(details.url)) return callback({});
    log.warn("network_blocked", { host: hostOf(details.url), from: "gaze" });
    callback({ cancel: true });
  });
  ses.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(gazeMediaAllowed(contents === overlay, permission, "mediaTypes" in details ? (details.mediaTypes ?? []) : [], audio)),
  );
  ses.setPermissionCheckHandler((contents, permission, _origin, details) =>
    gazeMediaAllowed(contents === overlay, permission, details.mediaType ? [details.mediaType] : [], audio),
  );
}

/** The gaze partition's session, with the gaze:// scheme served (once). Shared by the overlays and the aim test windows. */
export function gazeSession(roots: GazeRoots, profileDir: string, log: Logger): Session {
  const ses = session.fromPartition(GAZE_PARTITION);
  serveGazeScheme(ses, roots, profileDir, log);
  return ses;
}

/** A transparent, click-through window over the primary display that runs the face tracking page. */
export function createOverlay({ log, roots, aimTest, profileDir, onFailed, bounds, page = "overlay.html", preload = "gazePreload.js", tracker = true, audio = !aimTest }: OverlayOptions): OverlayHandle {
  const ses = gazeSession(roots, profileDir, log);

  const { x, y, width, height } = bounds ?? screen.getPrimaryDisplay().bounds;
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    hasShadow: false,
    focusable: aimTest,
    webPreferences: {
      partition: GAZE_PARTITION,
      preload: path.join(__dirname, preload),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // The frame loop must keep running while another app has focus.
      backgroundThrottling: false,
    },
  });
  // Captured now: win.webContents throws once the window is destroyed.
  const contents = win.webContents;
  // The aim test uses Space in place of "open": it never needs the microphone.
  if (tracker) lockDownSession(ses, contents, audio, log);
  // The page's CSP stops requests (MediaPipe's metrics POST) before the filter above sees them; the page reports each one.
  contents.ipc.on("gaze:blocked", (_event, raw: unknown) => {
    const blocked = parseBlocked(raw);
    if (blocked) log.warn("network_blocked", { host: blocked.host, from: "gaze-page" });
    else log.warn("gaze_message_invalid", { channel: "gaze:blocked" });
  });
  // Above other always-on-top windows (taskbar included), so the highlight is never hidden.
  win.setAlwaysOnTop(true, "screen-saver");
  if (!aimTest) win.setIgnoreMouseEvents(true);
  // A press while the window has lost the keyboard goes to another app and the target times out;
  // the log shows when that happened, so such a run is not mistaken for a real one. "focused: true"
  // is Electron's view: Windows can still keep another app in front (the page asks for a click first).
  if (aimTest) {
    win.on("focus", () => log.info("gaze_aim_focus", { focused: true }));
    win.on("blur", () => log.info("gaze_aim_focus", { focused: false }));
  }
  // A dead or hung page would leave gaze mode "on" (tray checked, keyword worker running) with nothing
  // tracking the face; the caller turns it off, as for a page that never loaded.
  contents.on("render-process-gone", (_event, details) => {
    log.error("gaze_overlay_gone", { reason: details.reason, exitCode: details.exitCode });
    onFailed?.(`render process gone: ${details.reason}`);
  });
  contents.on("unresponsive", () => {
    log.error("gaze_overlay_unresponsive", {});
    onFailed?.("unresponsive");
  });
  // In the aim test the window is focusable, so Alt+F4 destroys it without the renderer dying: gaze
  // mode would stay on with no overlay (and, with no idle timeout there, never turn off).
  let closing = false;
  win.on("closed", () => {
    if (closing) return;
    log.error("gaze_overlay_closed", {});
    onFailed?.("closed");
  });

  win
    .loadURL(pageUrl(page))
    .then(() => {
      if (win.isDestroyed()) return;
      if (aimTest) {
        win.show();
        win.focus();
      } else {
        // Never takes focus from the app the user is in.
        win.showInactive();
      }
    })
    .catch((err: unknown) => {
      log.error("gaze_overlay_load_failed", { error: String(err) });
      onFailed?.(String(err));
    });

  return {
    win,
    close: () => {
      closing = true;
      if (!win.isDestroyed()) win.destroy();
    },
  };
}

/** The overlay as the gaze controller drives it: messages to and from this window's page only. */
export function overlayPort<Out extends object = MainToPage, In extends object = PageToMain>(options: OverlayOptions): OverlayPort<Out, In> {
  const { win, close } = createOverlay(options);
  // Captured now: win.webContents throws once the window is destroyed.
  const contents = win.webContents;
  return {
    send: (channel, payload) => {
      if (!contents.isDestroyed()) contents.send(String(channel), payload);
    },
    on: (channel, listener) => contents.ipc.on(String(channel), (_event, raw: unknown) => listener(raw)),
    close,
  };
}
