import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen, shell, Tray, type NativeImage } from "electron";
import path from "node:path";
import { autostartEntry, autostartFile, isAutostartEnabled, setAutostart } from "./core/autostart";
import { Budget, BudgetedJudge } from "./core/budget";
import { buildCatalog } from "./core/catalog";
import { findBrowser } from "./core/catalog/chrome";
import { CatalogIndex, toWire } from "./core/catalogIndex";
import { appDataDir, loadConfig, type Config } from "./core/config";
import { createJudge } from "./core/jev";
import { launchAll } from "./core/launch";
import { createLogger } from "./core/log";
import { MemoryStore } from "./core/memory";
import { currentPlatform } from "./core/platform";
import { Refresher } from "./core/refresher";
import { Resolver } from "./core/resolver";
import type { LaunchOutcome, LaunchRequest, ResolveReply } from "./core/types";

const WINDOW_WIDTH = 720;
const WINDOW_HEIGHT = 340;
/** Where the bar sits, as a fraction of the screen height (upper third, like other launchers). */
const WINDOW_TOP_FRACTION = 0.22;
/** Passed by the Linux desktop shortcut: show or hide the bar. */
const TOGGLE_FLAG = "--toggle";
const TRAY_ICON_SIZE = 32;
const TRAY_DISC_RADIUS = 13;
/** Rebuild the catalog in the background when the bar opens and it is older than this, so pages visited today appear. */
const CATALOG_MAX_AGE_MS = 15 * 60_000;

/** An amber disc drawn in code, so the repo carries no binary assets. */
function trayIcon(): NativeImage {
  const centre = (TRAY_ICON_SIZE - 1) / 2;
  const pixels = Buffer.alloc(TRAY_ICON_SIZE * TRAY_ICON_SIZE * 4);
  for (let y = 0; y < TRAY_ICON_SIZE; y++) {
    for (let x = 0; x < TRAY_ICON_SIZE; x++) {
      if (Math.hypot(x - centre, y - centre) > TRAY_DISC_RADIUS) continue;
      const i = (y * TRAY_ICON_SIZE + x) * 4;
      pixels[i] = 0x2f; // B
      pixels[i + 1] = 0x9e; // G
      pixels[i + 2] = 0xe8; // R
      pixels[i + 3] = 0xff; // A
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: TRAY_ICON_SIZE, height: TRAY_ICON_SIZE, scaleFactor: 2 });
}

async function start(): Promise<void> {
  await app.whenReady();
  app.setAppUserModelId("jev-launcher");

  const dataDir = appDataDir();
  const log = createLogger(path.join(dataDir, "logs"));
  const loaded = loadConfig(dataDir, log);
  let config: Config = loaded.config;
  const memory = MemoryStore.load(path.join(dataDir, "memory.json"), log);
  const budget = Budget.load(
    path.join(dataDir, "usage.json"),
    { dailyUsd: config.jevDailyCapUsd, monthlyUsd: config.jevMonthlyCapUsd },
    log,
  );
  const rawJudge = createJudge(process.env.TYPESAFE_API_KEY);
  const judge = rawJudge ? new BudgetedJudge(rawJudge, budget) : null;
  if (!judge) log.warn("jev_no_key", { hint: "set TYPESAFE_API_KEY; running on local matching" });
  const platform = currentPlatform();
  const browser = await findBrowser(platform);
  const chromeExe = browser?.exe ?? null;
  if (!browser) log.warn("browser_not_found", {});

  const loadIndex = (): Promise<CatalogIndex> =>
    buildCatalog(config, log, browser).then(
      (catalog) => new CatalogIndex(catalog),
      (err: unknown) => {
        log.error("catalog_failed", { error: String(err) });
        return new CatalogIndex({ entries: [], profiles: [], personalProfiles: [], aliases: {} });
      },
    );
  const index = new Refresher(loadIndex, CATALOG_MAX_AGE_MS, Date.now, (err) => log.error("catalog_refresh_failed", { error: String(err) }));

  // Windows: the Run registry key via Electron. Linux: an XDG autostart entry (Electron's API is Windows/macOS only).
  const loginSettings = { path: process.execPath, args: [app.getAppPath()] };
  const autostart = autostartFile();
  const startAtLogin = {
    enabled: (): boolean => (platform === "win32" ? app.getLoginItemSettings(loginSettings).openAtLogin : isAutostartEnabled(autostart)),
    set: (on: boolean): void => {
      if (platform === "win32") app.setLoginItemSettings({ ...loginSettings, openAtLogin: on });
      else setAutostart(on, autostart, autostartEntry(process.execPath, app.getAppPath()));
    },
  };
  if (loaded.created) startAtLogin.set(true);

  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win
    .loadFile(path.join(__dirname, "renderer", "popup.html"))
    // Started by the desktop's shortcut (`--toggle`) while not yet running: show the bar right away.
    .then(() => {
      if (process.argv.includes(TOGGLE_FLAG)) toggle();
    })
    .catch((err: unknown) => log.error("popup_load_failed", { error: String(err) }));
  win.on("blur", () => win.hide());

  const toggle = (): void => {
    if (win.isVisible()) {
      win.hide();
      return;
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    win.setBounds({
      x: Math.round(area.x + (area.width - WINDOW_WIDTH) / 2),
      y: Math.round(area.y + area.height * WINDOW_TOP_FRACTION),
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
    });
    win.show();
    win.focus();
    win.webContents.send("shown");
    index.refreshIfStale();
  };

  // GNOME on Wayland refuses global key grabs, so on Linux the desktop's own shortcut runs
  // `electron <repo> --toggle` (set up by scripts/setup-linux.sh) and lands in second-instance below.
  const hotkeyOk = platform === "win32" ? globalShortcut.register(config.hotkey, toggle) : null;
  if (hotkeyOk === false) log.error("hotkey_unavailable", { hotkey: config.hotkey });
  app.on("second-instance", toggle);
  app.on("will-quit", () => globalShortcut.unregisterAll());

  ipcMain.handle("resolve", async (_event, id: number, text: string): Promise<ResolveReply> => {
    try {
      const resolver = new Resolver(await index.current(), judge, () => memory.remembered, log);
      const result = await resolver.resolve(text);
      log.info("resolved", {
        requestId: id,
        offline: result.offline,
        budgetReached: result.budgetReached,
        jev: result.jev,
        items: result.resolutions.map((r) => ({ item: r.item, status: r.status, source: r.source, confidence: r.confidence, pick: r.options[0]?.label ?? null })),
      });
      updateTooltip();
      return { id, resolutions: result.resolutions, offline: result.offline, budgetReached: result.budgetReached };
    } catch (err) {
      log.error("resolve_failed", { requestId: id, error: String(err) });
      throw err;
    }
  });

  ipcMain.handle("launch", async (_event, request: LaunchRequest): Promise<LaunchOutcome[]> => {
    const idx = await index.current();
    const outcomes = launchAll(idx.fromWire(request.targets), chromeExe, log);
    for (const c of request.corrections) memory.remember(c.item, idx.fromWire(c.targets).map(toWire));
    log.info("picked", { corrections: request.corrections.length, failed: outcomes.filter((o) => !o.ok).length });
    return outcomes;
  });

  ipcMain.handle("forget", (_event, item: string) => memory.forget(item));
  ipcMain.on("hide", () => win.hide());

  const tray = new Tray(trayIcon());
  function updateTooltip(): void {
    const spend = budget.summary();
    const status = [
      judge ? "Jev connected" : "no TYPESAFE_API_KEY: local matching only",
      `$${spend.dayUsd.toFixed(3)} of $${spend.caps.dailyUsd.toFixed(2)} today, $${spend.monthUsd.toFixed(2)} of $${spend.caps.monthlyUsd.toFixed(2)} this month`,
      hotkeyOk === null ? "shortcut set in desktop settings" : hotkeyOk ? config.hotkey : `${config.hotkey} is taken by another app`,
    ].join(" · ");
    tray.setToolTip(`Jev Launcher — ${status}`);
  }
  updateTooltip();
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open launcher (${config.hotkey})`, click: toggle },
      { type: "separator" },
      {
        label: "Refresh app list and settings",
        click: () => {
          config = loadConfig(dataDir, log).config;
          index.refreshNow();
        },
      },
      { label: "Edit settings…", click: () => void shell.openPath(loaded.file) },
      { label: "Open logs folder", click: () => void shell.openPath(path.join(dataDir, "logs")) },
      { label: "Forget all corrections", click: () => memory.clear() },
      {
        label: platform === "win32" ? "Start with Windows" : "Start at login",
        type: "checkbox",
        checked: startAtLogin.enabled(),
        click: (item) => startAtLogin.set(item.checked),
      },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
  tray.on("click", toggle);

  log.info("started", { platform, hotkey: config.hotkey, hotkeyOk, jev: judge !== null, browser: browser?.name ?? null });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start().catch((err: unknown) => {
    process.stderr.write(`jev-launcher failed to start: ${String(err)}\n`);
    app.exit(1);
  });
}
