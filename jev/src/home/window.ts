// The home window: a normal framed window where the user picks a control mode and sees what is ready. Default
// session (main's request filter already limits it to local files), sandboxed preload, no remote content, not
// always-on-top. Created on the first show and again after the user closes it, so it costs nothing while unused.
import path from "node:path";
import { BrowserWindow } from "electron";
import { HOME_PAGE_PARSERS, type HomePageToMain, type HomeSection, type HomeState } from "../core/control/homeProtocol";
import type { Logger } from "../core/log";
import { CLOUD_PAGE_PARSERS, type CloudPageToMain, type CloudState } from "./cloudProtocol";

const WINDOW_WIDTH = 800;
const WINDOW_HEIGHT = 760;
const WINDOW_MIN_WIDTH = 480;
const WINDOW_MIN_HEIGHT = 520;
const WINDOW_TITLE = "Jev Launcher: control";

export interface HomeWindow {
  /** Opens the window, or brings it to the front; `"help"` scrolls to the list of things to say. */
  show(section?: HomeSection): void;
  /** The latest state; kept, and sent again whenever the page (re)loads. */
  send(state: HomeState): void;
  /** Listens to one page message. The payload has already passed its parser in homeProtocol.ts. */
  on<K extends keyof HomePageToMain>(channel: K, listener: (payload: HomePageToMain[K]) => void): void;
  /** The cloud brain section's state (never the key); kept and sent again on reload like `send`. */
  sendCloud(state: CloudState): void;
  /** Listens to one of the cloud section's messages, after its parser in cloudProtocol.ts. */
  onCloud<K extends keyof CloudPageToMain>(channel: K, listener: (payload: CloudPageToMain[K]) => void): void;
  close(): void;
}

export interface HomeWindowOptions {
  log: Logger;
  /** The window was closed by the user (or by `close()`). */
  onClosed(): void;
}

type Listener = (payload: never) => void;
type Channel = keyof HomePageToMain | keyof CloudPageToMain;
const PARSERS: Record<Channel, (raw: unknown) => unknown> = { ...HOME_PAGE_PARSERS, ...CLOUD_PAGE_PARSERS };

export function createHomeWindow({ log, onClosed }: HomeWindowOptions): HomeWindow {
  let win: BrowserWindow | null = null;
  let loaded = false;
  let state: HomeState | null = null;
  let cloudState: CloudState | null = null;
  let pendingSection: HomeSection | undefined;
  const listeners: [Channel, Listener][] = [];

  const live = (): BrowserWindow | null => (win && !win.isDestroyed() ? win : null);

  const pushState = (): void => {
    const w = live();
    if (w && loaded && state) w.webContents.send("home:state", state);
    if (w && loaded && cloudState) w.webContents.send("home:cloud-state", cloudState);
  };
  const pushSection = (): void => {
    const w = live();
    if (!w || !loaded || !pendingSection) return;
    w.webContents.send("home:section", { section: pendingSection });
    pendingSection = undefined;
  };

  function open(): BrowserWindow {
    const created = new BrowserWindow({
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
      minWidth: WINDOW_MIN_WIDTH,
      minHeight: WINDOW_MIN_HEIGHT,
      title: WINDOW_TITLE,
      show: false,
      resizable: true,
      alwaysOnTop: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "homePreload.js"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    created.removeMenu();
    loaded = false;
    const contents = created.webContents;

    // The page never navigates and never opens windows: any attempt is refused.
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());

    for (const [channel, listener] of listeners) attach(contents, channel, listener);

    contents.on("did-finish-load", () => {
      loaded = true;
      pushState();
      pushSection();
    });
    contents.on("render-process-gone", (_event, details) => log.error("home_window_gone", { reason: details.reason }));
    created.once("ready-to-show", () => {
      if (!created.isDestroyed()) created.show();
    });
    created.on("closed", () => {
      if (win === created) {
        win = null;
        loaded = false;
      }
      onClosed();
    });
    created.loadFile(path.join(__dirname, "home", "home.html")).catch((err: unknown) => {
      log.error("home_window_load_failed", { error: String(err) });
    });
    return created;
  }

  function attach(contents: Electron.WebContents, channel: Channel, listener: Listener): void {
    contents.ipc.on(channel, (_event, raw: unknown) => {
      const payload = PARSERS[channel](raw);
      if (payload === null) {
        // The channel name is fixed text; what the page sent is not logged.
        log.warn("home_payload_invalid", { channel });
        return;
      }
      try {
        listener(payload as never);
      } catch (err) {
        log.error("home_listener_failed", { channel, error: String(err) });
      }
    });
  }

  return {
    show(section) {
      pendingSection = section;
      let w = live();
      if (!w) {
        w = open();
        win = w;
        return;
      }
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
      pushSection();
    },
    send(next) {
      state = next;
      pushState();
    },
    on(channel, listener) {
      listeners.push([channel, listener as Listener]);
      const w = live();
      if (w) attach(w.webContents, channel, listener as Listener);
    },
    sendCloud(next) {
      cloudState = next;
      pushState();
    },
    onCloud(channel, listener) {
      listeners.push([channel, listener as Listener]);
      const w = live();
      if (w) attach(w.webContents, channel, listener as Listener);
    },
    close() {
      const w = live();
      if (w) w.destroy();
    },
  };
}
