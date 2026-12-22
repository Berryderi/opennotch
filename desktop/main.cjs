// OpenNotch desktop app (Windows first; Andrei, 2026-11-29: "make pocketnotch a whole desktop app ... work on however
// many monitors the user has"). It runs the OpenNotch server itself, shows the PC page (/desk/host?engine=jev) in its
// own window, gives that page every monitor (no Chrome picker) and lives in the tray. It starts with Windows if the
// owner says yes (asked on the first start).
//   npm run app:build   once (and after updates), then   npm run app
// The phone side is unchanged: the /desk web page, reached through `tailscale serve` as before.
// Jev runs inside it (Andrei, 2026-11-29: Jev is a function of OpenNotch, phone only): jev/dist/engine.js, built by
// npm run app:build. No separate Jev app to open.
"use strict";
const { app, BrowserWindow, Menu, Tray, desktopCapturer, dialog, ipcMain, nativeImage, screen, session, shell } = require("electron");
const { spawn } = require("node:child_process");
const { createHmac, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { moveOldUserData } = require("./migrate.cjs");

const ROOT = path.join(__dirname, "..");
const PORT = Number(process.env.OPENNOTCH_PORT) || 3000;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HOST_URL = `${ORIGIN}/desk/host?engine=jev`;
const HOST_KEY = randomBytes(32).toString("hex"); // new at each start: our window's requests carry it, so the server knows them from other programs on the PC
const HIDDEN_FLAG = "--hidden"; // started with Windows: stay in the tray
const LOGIN_NAME = "OpenNotch"; // the name in Windows' startup list (Electron's default would be "electron.app.Electron")
const OLD_NAME = "pocketnotch"; // the app's name until 2026-11-30: its settings folder; "PocketNotch" in the startup list
const OLD_LOGIN_NAME = "PocketNotch";
// Starts on this PC are often slow when it is busy (13 to 60 s in most of the last logged starts, 1 to 3 s at first; two
// gave up at 60 s while the server was up). The wait ends when the server's process exits, or after this long.
const SERVER_WAIT_MAX_MS = 5 * 60_000;
// Shown in the window while the server starts (a data: page: nothing to load, no script).
const STARTING_PAGE = `data:text/html;charset=utf-8,${encodeURIComponent(
  '<!doctype html><meta charset="utf-8"><title>OpenNotch</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:#f3efe6;color:#2b2b2b;font:20px system-ui,sans-serif"><div style="text-align:center"><p style="font-size:28px;margin:0 0 8px">Starting OpenNotch…</p><p style="margin:0;color:#6b6b6b">This can take a minute when the PC is busy.</p></div>',
)}`;
const SERVER_POLL_MS = 300;
const TRAY_ICON_SIZE = 32;
const TRAY_DISC_RADIUS = 13;
const ACCENT = [0x7d, 0x7a, 0x4f]; // the app's olive

// OPENNOTCH_USER_DATA: another settings/log folder (a second copy, or a test run that must not touch the real one).
// Otherwise the old PocketNotch folder moves to OpenNotch's once, before anything (the single-instance lock included)
// uses it; if it can't move, the app keeps running from it.
let userDataMove = "override";
if (process.env.OPENNOTCH_USER_DATA) app.setPath("userData", process.env.OPENNOTCH_USER_DATA);
else {
  const moved = moveOldUserData(path.join(app.getPath("appData"), OLD_NAME), app.getPath("userData"));
  userDataMove = moved.result;
  app.setPath("userData", moved.use);
}

let win = null;
let tray = null;
let server = null;
let quitting = false;
let jev = null; // the Jev engine, once started
let jevEnginePromise = null;

// ---- Jev (phone only): its data lives in userData/jev; the bridge file tells OpenNotch's server where it listens
function jevDataDir() {
  return path.join(app.getPath("userData"), "jev");
}
/** Where Andrei's old jev-launcher setup is copied from, once. A test run (own OPENNOTCH_USER_DATA) copies nothing. */
function jevCopyFrom() {
  if (process.env.OPENNOTCH_USER_DATA) return process.env.OPENNOTCH_JEV_COPY_FROM || null;
  return path.join(app.getPath("appData"), "jev-launcher");
}
async function startJev() {
  const file = path.join(ROOT, "jev", "dist", "engine.js");
  if (!fs.existsSync(file)) {
    log("jev_not_built");
    return null;
  }
  try {
    const { startJevEngine } = require(file);
    const engine = await startJevEngine({
      dataDir: jevDataDir(),
      copyFrom: jevCopyFrom(),
      jevRoot: path.join(ROOT, "jev"),
      notify: (title, text) => {
        if (tray) tray.displayBalloon({ title, content: text });
      },
    });
    log("jev_started");
    return engine;
  } catch (err) {
    log("jev_start_failed", { error: String(err && err.message ? err.message : err).slice(0, 200) });
    return null;
  }
}

// ---- structured log (userData/opennotch.log): events and counts, never page content or the pairing code
function log(event, data = {}) {
  try {
    fs.appendFileSync(path.join(app.getPath("userData"), "opennotch.log"), `${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`);
  } catch {
    /* logging must never take the app down */
  }
}

// ---- settings (userData/settings.json): only "start with Windows"
function settingsFile() {
  return path.join(app.getPath("userData"), "settings.json");
}
function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
  } catch {
    return {};
  }
}
const loginItem = { path: process.execPath, args: [ROOT, HIDDEN_FLAG] };

/** Makes Windows' startup list match the setting (on: also at every start, so a moved folder is picked up). */
function applyStartWithWindows(on) {
  // Unpackaged (npm run app): Windows starts electron.exe with this folder, hidden in the tray.
  app.setLoginItemSettings({ ...loginItem, openAtLogin: on, name: LOGIN_NAME });
  // The first version wrote the entry under Electron's default name, and until 2026-11-30 it was "PocketNotch": remove those.
  app.setLoginItemSettings({ ...loginItem, openAtLogin: false });
  app.setLoginItemSettings({ ...loginItem, openAtLogin: false, name: OLD_LOGIN_NAME });
}

function saveStartWithWindows(on) {
  fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), startWithWindows: on }, null, 2));
  log("start_with_windows", { on });
}

function setStartWithWindows(on) {
  applyStartWithWindows(on);
  saveStartWithWindows(on);
}

/** The first start's question. Off unless the answer is Yes: Enter, Esc and closing the box all mean No. */
async function askStartWithWindows(parent) {
  const question = {
    type: "question",
    title: "OpenNotch",
    message: "Start OpenNotch when Windows starts?",
    detail: "It then waits in the tray after you sign in, so your paired phone can see this PC's screen and talk to it. You can change this any time from the tray icon.",
    buttons: ["Yes", "No"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const { response } = await (parent ? dialog.showMessageBox(parent, question) : dialog.showMessageBox(question));
  const on = response === 0;
  // "No" from a second copy or a test run (its own settings folder) is only noted: it must not remove the real entry.
  if (!on && process.env.OPENNOTCH_USER_DATA) saveStartWithWindows(false);
  else setStartWithWindows(on);
}

// ---- the server: `next start` on 127.0.0.1 with Electron's own Node (no separate Node install needed)
async function serverAnswers() {
  try {
    // POST without a code: 401 means this is a OpenNotch new enough to know about monitors (404 = an older one).
    const res = await fetch(`${ORIGIN}/api/desk/screens`, { method: "POST", signal: AbortSignal.timeout(2000) });
    return res.status;
  } catch {
    return 0;
  }
}

/** Whether our own server answers: only it has HOST_KEY, so a program that took the port first can't pass. */
async function ourServerAnswers() {
  const nonce = randomBytes(32).toString("hex");
  try {
    const res = await fetch(`${ORIGIN}/api/desk/config`, { headers: { "x-opennotch-prove": nonce }, redirect: "error", signal: AbortSignal.timeout(2000) });
    return (await res.json()).proof === createHmac("sha256", HOST_KEY).update(nonce).digest("hex");
  } catch {
    return false;
  }
}

/** Closes the "Starting OpenNotch" window: it must not sit behind an error box, or go on talking to whatever program takes the port. */
function dropWindow() {
  if (win) win.destroy();
  win = null;
}

async function startServer() {
  // Never a server this app didn't start, even one that answers like ours: the Claude key is pasted on its page.
  const already = await serverAnswers();
  if (already !== 0) {
    log("server_port_taken", { port: PORT, status: already });
    dropWindow();
    dialog.showErrorBox("OpenNotch", `Port ${PORT} is used by another program (maybe an older OpenNotch, or npm run demo). Close it, or restart the PC, then start OpenNotch again.`);
    return false;
  }
  if (!fs.existsSync(path.join(ROOT, ".next", "BUILD_ID"))) {
    dropWindow();
    dialog.showErrorBox("OpenNotch", "OpenNotch isn't built yet. Run: npm run app:build");
    return false;
  }
  const out = fs.openSync(path.join(app.getPath("userData"), "server.log"), "a");
  server = spawn(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(PORT), "-H", "127.0.0.1"], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_ENV: "production", JEV_BRIDGE_FILE: path.join(jevDataDir(), "bridge.json"), OPENNOTCH_HOST_KEY: HOST_KEY, DESK_DATA_DIR: app.getPath("userData") },
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  function serverStopped(code, error) {
    if (!server) return; // A failed spawn can emit both error and exit.
    if (error) log("server_start_failed", { error: error.message });
    else log("server_exit", { code });
    server = null;
    if (quitting) return;
    // First the window: it must not go on talking to whatever program takes the port next.
    dropWindow();
    const reason = error ? "didn't start" : "stopped";
    dialog.showErrorBox("OpenNotch", `The OpenNotch server ${reason}. Start OpenNotch again.`);
    app.quit();
  }
  server.on("error", (error) => serverStopped(null, error));
  server.on("exit", (code) => serverStopped(code));
  // The tray is there for the whole wait (up to 5 minutes), so closing the "Starting" window never leaves nothing visible and Quit works.
  buildTray();
  const until = Date.now() + SERVER_WAIT_MAX_MS;
  while (Date.now() < until && server) {
    if (await ourServerAnswers()) {
      log("server_ready", { port: PORT });
      return true;
    }
    await new Promise((r) => setTimeout(r, SERVER_POLL_MS));
  }
  if (!server) return false; // serverStopped already reported the failure.
  log("server_timeout", { port: PORT });
  dropWindow();
  dialog.showErrorBox("OpenNotch", "The OpenNotch server didn't start in time.");
  return false;
}

// ---- monitors, left to right as they sit on the desk (the phone swipes through them in this order)
async function listScreens() {
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay().id;
  const rows = sources
    .map((s) => ({ source: s, display: displays.find((d) => String(d.id) === s.display_id) }))
    .filter((r) => r.display)
    .sort((a, b) => a.display.bounds.x - b.display.bounds.x || a.display.bounds.y - b.display.bounds.y);
  // A capture source without a matching display (rare) still gets listed, after the known ones.
  for (const s of sources) if (!rows.some((r) => r.source.id === s.id)) rows.push({ source: s, display: null });
  return rows.map(({ source, display }, i) => ({
    id: source.id,
    label: `Monitor ${i + 1}${display && display.id === primary ? " (main)" : ""}`,
    width: display ? Math.round(display.bounds.width * display.scaleFactor) : 1920,
    height: display ? Math.round(display.bounds.height * display.scaleFactor) : 1080,
  }));
}

const fromOurPage = (url) => {
  try {
    return new URL(url).origin === ORIGIN;
  } catch {
    return false;
  }
};

// ---- window and tray
function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow(hidden) {
  win = new BrowserWindow({
    width: 1100,
    height: 760,
    show: false,
    title: "OpenNotch",
    backgroundColor: "#f3efe6",
    autoHideMenuBar: true,
    // backgroundThrottling off: in the tray the page has no media while capture is paused, so Chromium would run its
    // 1 s status poll about once a minute, and that poll is what notices a phone and starts the capture.
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  // Only our own pages load in the window; https links open in the normal browser; nothing else opens.
  win.webContents.on("will-navigate", (e, url) => {
    if (fromOurPage(url)) return;
    e.preventDefault();
    if (url.startsWith("https://")) void shell.openExternal(url);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  // Closing the window keeps OpenNotch running in the tray (the phone stays connected); Quit is in the tray menu.
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  win.once("ready-to-show", () => {
    if (!hidden) win.show();
  });
  void win.loadURL(STARTING_PAGE);
}

function trayIcon() {
  const centre = (TRAY_ICON_SIZE - 1) / 2;
  const pixels = Buffer.alloc(TRAY_ICON_SIZE * TRAY_ICON_SIZE * 4);
  for (let y = 0; y < TRAY_ICON_SIZE; y++) {
    for (let x = 0; x < TRAY_ICON_SIZE; x++) {
      const d = Math.hypot(x - centre, y - centre);
      const alpha = Math.max(0, Math.min(1, TRAY_DISC_RADIUS + 0.5 - d)); // a soft edge
      const i = (y * TRAY_ICON_SIZE + x) * 4; // BGRA
      pixels[i] = ACCENT[2];
      pixels[i + 1] = ACCENT[1];
      pixels[i + 2] = ACCENT[0];
      pixels[i + 3] = Math.round(alpha * 255);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: TRAY_ICON_SIZE, height: TRAY_ICON_SIZE });
}

function buildTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("OpenNotch");
  const menu = () =>
    Menu.buildFromTemplate([
      { label: "Open OpenNotch", click: showWindow },
      { label: "Start with Windows", type: "checkbox", checked: app.getLoginItemSettings({ ...loginItem, name: LOGIN_NAME }).openAtLogin, click: (item) => setStartWithWindows(item.checked) },
      { type: "separator" },
      { label: "Quit OpenNotch", click: () => app.quit() },
    ]);
  tray.setContextMenu(menu());
  tray.on("right-click", () => tray.setContextMenu(menu()));
  tray.on("click", showWindow);
}

// ---- start
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(async () => {
    log("app_start", { version: app.getVersion(), electron: process.versions.electron, userDataMove });
    // The PC page in jev mode only captures screens: video capture for our page only, never the microphone (phone only:
    // the PC mic stays off even if a page asked for it, e.g. the VoiceOS audio mode opened in this window).
    // Electron's desktop capture (chromeMediaSource "desktop") asks with an empty list: anything but audio is fine.
    const videoOnly = (types) => Array.isArray(types) && types.every((t) => t === "video");
    session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
      const allowed = permission === "media" && fromOurPage(details.requestingUrl) && videoOnly(details.mediaTypes);
      if (!allowed) log("permission_denied", { permission, mediaTypes: details.mediaTypes ?? null });
      done(allowed);
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) => permission === "media" && fromOurPage(origin) && details.mediaType !== "audio");
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${ORIGIN}/api/desk/*`] }, (details, done) => {
      const ours = win && details.webContentsId === win.webContents.id;
      done({ requestHeaders: ours ? { ...details.requestHeaders, "x-opennotch-host": HOST_KEY } : details.requestHeaders });
    });
    // The Claude key for Jev's cloud brain: pasted on the PC page, straight to this process (never through the server),
    // encrypted by Windows for this app. The page only ever learns whether one is saved.
    ipcMain.handle("opennotch:claude-key", async (e, action, pasted) => {
      if (!fromOurPage(e.senderFrame?.url ?? "")) throw new Error("not allowed");
      const engine = await jevEnginePromise;
      if (!engine) return { jev: false, saved: false, result: "unavailable" };
      let result = null;
      if (action === "save" && typeof pasted === "string") result = engine.saveClaudeKey(pasted);
      else if (action === "remove") result = engine.removeClaudeKey() ? "removed" : "failed";
      return { jev: true, saved: engine.hasClaudeKey(), result };
    });
    ipcMain.handle("opennotch:screens", async (e) => {
      if (!fromOurPage(e.senderFrame?.url ?? "")) throw new Error("not allowed");
      const list = await listScreens();
      log("screens_listed", { count: list.length });
      return list;
    });
    const startWithWindows = readSettings().startWithWindows;
    // Re-applied only when on (keeps the entry pointing here); "off" is changed only from the tray or the first-start
    // question, so a second copy or a test run with its own settings never removes the real entry.
    if (startWithWindows === true) applyStartWithWindows(true);
    jevEnginePromise = startJev().then((engine) => (jev = engine));
    const hidden = process.argv.includes(HIDDEN_FLAG);
    createWindow(hidden); // shows "Starting OpenNotch…" while the server starts
    if (!(await startServer())) {
      if (!quitting) app.quit();
      return;
    }
    void win.loadURL(HOST_URL);
    // Never chosen yet: ask, over the window when it is showing. Not awaited, so the phone can connect while it waits.
    if (typeof startWithWindows !== "boolean") {
      askStartWithWindows(!hidden && win.isVisible() ? win : null).catch((err) => log("start_with_windows_ask_failed", { error: String(err?.message ?? err).slice(0, 200) }));
    }
  });
  app.on("window-all-closed", () => {
    /* stays in the tray */
  });
  app.on("before-quit", () => {
    quitting = true;
    if (server) server.kill();
    // Jev's stop deletes bridge.json first thing; one still starting is stopped as soon as it is up.
    if (jev) void jev.stop();
    else if (jevEnginePromise) void jevEnginePromise.then((engine) => engine && engine.stop());
    log("app_quit");
  });
}
