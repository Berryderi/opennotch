import { readFile } from "node:fs/promises";
import path from "node:path";
import { BrowserWindow, session, type Rectangle, type Session, type WebContents } from "electron";
import { controlFileFor, controlMediaAllowed, gazeContentType, gazeRequestAllowed, GAZE_HOST, GAZE_SCHEME } from "../core/gaze/overlayRules";
import { scrubError } from "../core/screen/scrub";
import type { ControlMainToPage, ControlPageToMain } from "../core/control/pageProtocol";
import type { Logger } from "../core/log";
import { hostOf } from "../core/netGuard";
import type { OverlayPort } from "../gaze/controller";

/** Not "persist:": nothing about the overlays' session is written to disk. Separate from the gaze session, so its permissions cannot leak either way. */
export const CONTROL_PARTITION = "control";
const PRELOAD_FILE = "controlPreload.js";
const PAGE_FILE = "voice.html";
const HTTP_NOT_FOUND = 404;

export type ControlOverlayRole = "audio" | "draw";

export interface ControlOverlayOptions {
  log: Logger;
  /** Only `page` is used: the built page folder (dist/gaze). */
  roots: { page: string };
  /** The user's profile folder: files served can sit under it, and it is never logged. */
  profileDir: string;
  /** Where the window goes, in DIP. */
  bounds: Rectangle;
  /** "audio" runs the microphone (one, on the primary display); "draw" only draws. */
  role: ControlOverlayRole;
  /**
   * The page did not load, its renderer crashed or hung, or the window was closed by something other than
   * `close()`: voice control cannot work as it should, so the caller turns it off.
   */
  onFailed?: (error: string) => void;
}

/** The audio pages' webContents: the only ones the session's permission handlers say yes to. Entries leave when their window does. */
const audioPages = new Set<WebContents>();

/** Serves the page's files from the page folder; anything `controlFileFor` refuses is a 404. */
function serveScheme(ses: Session, pageRoot: string, profileDir: string, log: Logger): void {
  // The partition's session outlives each overlay window, and handle() throws if the scheme already has one.
  if (ses.protocol.isProtocolHandled(GAZE_SCHEME)) return;
  ses.protocol.handle(GAZE_SCHEME, async (request) => {
    const file = controlFileFor(request.url, pageRoot);
    if (!file) {
      log.warn("control_file_refused", { url: request.url });
      return new Response(null, { status: HTTP_NOT_FOUND });
    }
    try {
      return new Response(await readFile(file), { headers: { "content-type": gazeContentType(file) } });
    } catch (err) {
      // The file's own name is the app's (voice.js); its folder can be under the profile.
      log.warn("control_file_missing", { file: path.basename(file), error: scrubError(String(err), file, profileDir) });
      return new Response(null, { status: HTTP_NOT_FOUND });
    }
  });
}

/**
 * Nothing leaves the PC: every request but the page's own scheme, blob: and data: is cancelled. The microphone goes
 * to an audio page's webContents only, and nothing else (no camera, no location, no notifications) to anyone. Both
 * handlers are installed for every window, so a draw page created first never leaves the defaults (which allow all).
 */
function lockDownSession(ses: Session, log: Logger): void {
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (gazeRequestAllowed(details.url)) return callback({});
    log.warn("network_blocked", { host: hostOf(details.url), from: "control" });
    callback({ cancel: true });
  });
  ses.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(controlMediaAllowed(audioPages.has(contents), permission, "mediaTypes" in details ? (details.mediaTypes ?? []) : [])),
  );
  ses.setPermissionCheckHandler((contents, permission, _origin, details) =>
    controlMediaAllowed(contents !== null && audioPages.has(contents), permission, details.mediaType ? [details.mediaType] : []),
  );
}

/**
 * A transparent, click-through, always-on-top window over one display that runs voice control's page, as the
 * gaze overlays do. Messages to and from this window's page only. Closing it releases the microphone.
 */
export function controlOverlayPort({ log, roots, profileDir, bounds, role, onFailed }: ControlOverlayOptions): OverlayPort<ControlMainToPage, ControlPageToMain> {
  const ses = session.fromPartition(CONTROL_PARTITION);
  serveScheme(ses, roots.page, profileDir, log);
  lockDownSession(ses, log);

  const { x, y, width, height } = bounds;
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
    // Never takes the keyboard from the app the user is controlling.
    focusable: false,
    webPreferences: {
      partition: CONTROL_PARTITION,
      preload: path.join(__dirname, PRELOAD_FILE),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // Audio capture must keep running while another app has focus.
      backgroundThrottling: false,
    },
  });
  // Captured now: win.webContents throws once the window is destroyed.
  const contents = win.webContents;
  if (role === "audio") audioPages.add(contents);
  // Above other always-on-top windows (taskbar included), so the pill and badges are never hidden.
  win.setAlwaysOnTop(true, "screen-saver");
  win.setIgnoreMouseEvents(true);

  contents.on("render-process-gone", (_event, details) => {
    log.error("control_overlay_gone", { reason: details.reason, exitCode: details.exitCode });
    onFailed?.(`render process gone: ${details.reason}`);
  });
  contents.on("unresponsive", () => {
    log.error("control_overlay_unresponsive", {});
    onFailed?.("unresponsive");
  });
  let closing = false;
  win.on("closed", () => {
    audioPages.delete(contents);
    if (closing) return;
    log.error("control_overlay_closed", {});
    onFailed?.("closed");
  });

  win
    .loadURL(`${GAZE_SCHEME}://${GAZE_HOST}/${PAGE_FILE}?role=${role}`)
    .then(() => {
      // Never takes focus from the app the user is in.
      if (!win.isDestroyed()) win.showInactive();
    })
    .catch((err: unknown) => {
      log.error("control_overlay_load_failed", { error: scrubError(String(err), "", profileDir) });
      onFailed?.(String(err));
    });

  return {
    send: (channel, payload) => {
      if (!contents.isDestroyed()) contents.send(String(channel), payload);
    },
    on: (channel, listener) => contents.ipc.on(String(channel), (_event, raw: unknown) => listener(raw)),
    close: () => {
      closing = true;
      audioPages.delete(contents);
      if (!win.isDestroyed()) win.destroy();
    },
  };
}
