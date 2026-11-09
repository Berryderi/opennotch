import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, powerMonitor, screen, session, shell, Tray, utilityProcess, type NativeImage } from "electron";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { autostartEntry, autostartFile, isAutostartEnabled, setAutostart } from "./core/autostart";
import { buildCatalog } from "./core/catalog";
import { findBrowser } from "./core/catalog/chrome";
import { CatalogIndex, toWire } from "./core/catalogIndex";
import { appDataDir, gazeIdleMs, loadConfig, type Config } from "./core/config";
import { loadLlamaEmbedder } from "./core/llamaEmbedder";
import { type Embedder, LocalJudge, VectorCache } from "./core/localJudge";
import { MATCH_MODEL, matchModelDir, matchModelFile } from "./core/matchModel";
import { guardedFetch, hostOf, localPageUrl, pinnedModelUrl } from "./core/netGuard";
import { calibrationFile, loadCalibration, saveCalibration } from "./core/gaze/calibration";
import { cursorCalibrationFile, loadCursorCalibration, saveCursorCalibration } from "./core/gaze/cursorCalibration";
import { cursorHelperScript } from "./core/gaze/cursorHelper";
import type { CursorMainToPage, CursorPageToMain } from "./core/gaze/cursorProtocol";
import { layoutFrom, type Layout } from "./core/gaze/displays";
import { desktopIconsScript, readDesktopIcons, toPrimaryWindow } from "./core/gaze/icons";
import type { KeywordSet, KwsWorkerHandle } from "./core/gaze/keyword";
import { gazeMenuItems } from "./core/gaze/menu";
import { FACE_MODEL, faceModelDir, kwsModelDir } from "./core/gaze/models";
import type { GazeRoots } from "./core/gaze/overlayRules";
import { launchAll, spawnDetached } from "./core/launch";
import { createLogger, type Logger } from "./core/log";
import { MemoryStore } from "./core/memory";
import { currentPlatform } from "./core/platform";
import { Refresher } from "./core/refresher";
import { learnFromPick, namingWords, profileWords } from "./core/relatedWords";
import { WordStore } from "./core/wordStore";
import { Resolver } from "./core/resolver";
import type { LaunchOutcome, LaunchRequest, ResolveReply, VoiceStatus } from "./core/types";
import { MAX_LISTEN_MS, MODEL_LOAD_FAILED, SAMPLE_RATE, VoiceEngine, type WorkerHandle } from "./core/voice";
import { downloadModel, modelReady, removeCorruptFiles, voiceModelDir, type VoiceModel } from "./core/voiceModel";
import { GazeController, type GazeControllerDeps } from "./gaze/controller";
import { CursorController, type CursorControllerDeps } from "./gaze/cursorController";
import { aimWindowPort } from "./gaze/aimWindow";
import { spawnHelperProcess } from "./gaze/helperProcess";
import { overlayPort, registerGazeScheme } from "./gaze/overlay";

const WINDOW_WIDTH = 720;
const WINDOW_HEIGHT = 340;
/** Where the bar sits, as a fraction of the screen height (upper third, like other launchers). */
const WINDOW_TOP_FRACTION = 0.22;
/** Passed by the Linux desktop shortcut: show or hide the bar. */
const TOGGLE_FLAG = "--toggle";
/** Starts gaze mode as the aim test once the app is up: Space for "open", no microphone, numbers saved to the logs folder. */
const AIM_TEST_FLAG = "--gaze-aim-test";
const TRAY_ICON_SIZE = 32;
const TRAY_DISC_RADIUS = 13;
/** Rebuild the catalog in the background when the bar opens and it is older than this, so pages visited today appear. */
const CATALOG_MAX_AGE_MS = 15 * 60_000;
/** Recognising a spoken list takes well under a second (spec §2); this long means it is stuck. */
const VOICE_TIMEOUT_MS = 15_000;
/** The loaded model holds ~280 MB, so the speech process is stopped after this long unused. */
const VOICE_IDLE_MS = 5 * 60_000;
/** Slack over the bar's own cap before a recording is refused as malformed. */
const VOICE_SLACK_MS = 5_000;
const MS_PER_SECOND = 1000;
const MAX_VOICE_SAMPLES = ((MAX_LISTEN_MS + VOICE_SLACK_MS) / MS_PER_SECOND) * SAMPLE_RATE;
const PERCENT = 100;

/** The speech worker as a separate process, so a crash or a stuck decode cannot take the bar down. */
function spawnVoiceWorker(modelDir: string): WorkerHandle {
  const child = utilityProcess.fork(path.join(__dirname, "voiceWorker.js"), [modelDir], { serviceName: "jev-launcher voice", stdio: "ignore" });
  return {
    postMessage: (message) => child.postMessage(message),
    onMessage: (callback) => child.on("message", callback),
    onExit: (callback) => child.on("exit", callback),
    kill: () => void child.kill(),
  };
}

/** The matching model: downloaded if missing (pinned, hash-checked), then loaded. LocalJudge logs and retries a failure. */
function localEmbedder(dataDir: string, netFetch: typeof fetch, log: Logger): () => Promise<Embedder> {
  return async () => {
    const started = Date.now();
    await downloadModel(matchModelDir(dataDir), netFetch, () => {}, MATCH_MODEL);
    const embedder = await loadLlamaEmbedder(matchModelFile(dataDir));
    log.info("match_model_ready", { ms: Date.now() - started });
    return embedder;
  };
}

/** The keyword spotter as a separate process, like the voice worker. */
function spawnKeywordWorker(modelDir: string, set: KeywordSet): KwsWorkerHandle {
  const child = utilityProcess.fork(path.join(__dirname, "kwsWorker.js"), [modelDir, set], { serviceName: "jev-launcher keyword", stdio: "ignore" });
  return {
    postMessage: (message) => child.postMessage(message),
    onMessage: (callback) => child.on("message", callback),
    onExit: (callback) => child.on("exit", callback),
    kill: () => void child.kill(),
  };
}

/** Where each gaze model lives in the profile. */
function gazeModelDir(dataDir: string, model: VoiceModel): string {
  return model.id === FACE_MODEL.id ? faceModelDir(dataDir) : kwsModelDir(dataDir);
}

/** What the gaze:// scheme serves: the built pages, MediaPipe's wasm, and the downloaded face model. */
function gazeRoots(dataDir: string): GazeRoots {
  return {
    page: path.join(__dirname, "gaze"),
    wasm: path.join(app.getAppPath(), "node_modules", "@mediapipe", "tasks-vision", "wasm"),
    model: faceModelDir(dataDir),
  };
}

/** What main needs from either gaze mode. Both turn off when the session locks; only cursor mode reacts to the screens changing. */
interface GazeMode {
  readonly on: boolean;
  toggle(): void;
  recalibrate(): void;
  stop(): void;
  locked(): void;
  displaysChanged?(): void;
}

/** Gaze mode's real parts: camera overlay, icon reader, keyword worker, pinned downloads, opener. */
function gazeController(
  dataDir: string,
  config: Config,
  netFetch: typeof fetch,
  log: Logger,
  aimTest: boolean,
  ui: Pick<GazeControllerDeps, "onChange" | "notify" | "barVisible">,
): GazeController {
  const modelDir = (model: VoiceModel): string => gazeModelDir(dataDir, model);
  const roots = gazeRoots(dataDir);
  const calibration = calibrationFile(dataDir);
  return new GazeController({
    log,
    aimTest,
    hotkey: config.gazeHotkey,
    idleMs: gazeIdleMs(config),
    profileDir: os.homedir(),
    now: Date.now,
    every: (ms, fn) => {
      const timer = setInterval(fn, ms);
      return () => clearInterval(timer);
    },
    screen: () => {
      const { width, height } = screen.getPrimaryDisplay().bounds;
      return { width, height };
    },
    readIcons: () => readDesktopIcons(desktopIconsScript(app.getAppPath()), log).then((icons) => toPrimaryWindow(icons, screen.getPrimaryDisplay())),
    modelReady: (model) => modelReady(modelDir(model), model),
    downloadModel: (model) => downloadModel(modelDir(model), netFetch, () => {}, model),
    removeCorruptFiles: (model) => removeCorruptFiles(modelDir(model), model),
    createOverlay: (onFailed) => overlayPort({ log, roots, aimTest, profileDir: os.homedir(), onFailed }),
    spawnKeywordWorker: () => spawnKeywordWorker(kwsModelDir(dataDir), "icons"),
    opener: {
      openPath: (p) => shell.openPath(p),
      run: (cmd) => spawnDetached(cmd, (err) => log.error("gaze_spawn_failed", { file: cmd.file, error: String(err) })),
    },
    loadCalibration: () => loadCalibration(calibration, log),
    saveCalibration: (cal) => saveCalibration(calibration, cal),
    saveAimResult: (fileName, record) => writeFileSync(path.join(dataDir, "logs", fileName), JSON.stringify(record, null, 2)),
    ...ui,
  });
}

/** Every display in physical and DIP pixels. Electron's nativeOrigin is X11-only, so the physical rectangles come from dipToScreenRect. */
function currentLayout(): Layout {
  return layoutFrom(screen.getAllDisplays(), screen.getPrimaryDisplay().id, (bounds) => screen.dipToScreenRect(null, bounds));
}

/** Cursor mode's real parts: an overlay per display, the pointer helper, the keyword worker (six phrases), pinned downloads. */
function cursorController(dataDir: string, config: Config, netFetch: typeof fetch, log: Logger, aimTest: boolean, ui: Pick<CursorControllerDeps, "onChange" | "notify" | "barVisible">): CursorController {
  const roots = gazeRoots(dataDir);
  const calibration = cursorCalibrationFile(dataDir);
  const profileDir = os.homedir();
  return new CursorController({
    log,
    profileDir,
    now: Date.now,
    modelReady: (model) => modelReady(gazeModelDir(dataDir, model), model),
    downloadModel: (model) => downloadModel(gazeModelDir(dataDir, model), netFetch, () => {}, model),
    removeCorruptFiles: (model) => removeCorruptFiles(gazeModelDir(dataDir, model), model),
    hotkey: config.gazeHotkey,
    idleMs: gazeIdleMs(config),
    every: (ms, fn) => {
      const timer = setInterval(fn, ms);
      return () => clearInterval(timer);
    },
    after: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    layout: currentLayout,
    // Always click-through (aimTest false: the aim windows are separate); the tracker alone gets the camera, and the microphone unless this is the aim test.
    createOverlay: (display, role, onFailed) =>
      overlayPort<CursorMainToPage, CursorPageToMain>({
        log,
        roots,
        aimTest: false,
        profileDir,
        onFailed,
        bounds: display.dip,
        page: `cursor.html?role=${role}`,
        preload: "gazeCursorPreload.js",
        tracker: role === "tracker",
        audio: !aimTest,
      }),
    aimTest,
    createAimWindow: (display, onFailed) => aimWindowPort({ log, roots, profileDir, bounds: display.dip, onFailed }),
    saveAimResult: (fileName, record) => writeFileSync(path.join(dataDir, "logs", fileName), JSON.stringify(record, null, 2)),
    spawnKeywordWorker: () => spawnKeywordWorker(kwsModelDir(dataDir), "cursor"),
    // The helper leaves the launcher's own windows out of its lookups by this process id.
    spawnHelper: () => spawnHelperProcess(cursorHelperScript(app.getAppPath()), process.pid, log, profileDir),
    loadCalibration: () => loadCursorCalibration(calibration, log),
    saveCalibration: (cal) => saveCursorCalibration(calibration, cal),
    ...ui,
  });
}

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
  const words = WordStore.load(path.join(dataDir, "words.json"), log);
  // Requests from the main process go through here, and only the pinned model files pass. The global
  // fetch is replaced too, so code that calls fetch() directly is checked as well.
  const netFetch = guardedFetch(pinnedModelUrl, log, globalThis.fetch.bind(globalThis));
  globalThis.fetch = netFetch;
  // Decides on the device; nothing about the user is sent anywhere.
  const judge = new LocalJudge(localEmbedder(dataDir, netFetch, log), VectorCache.load(path.join(matchModelDir(dataDir), "vectors.json"), log), log);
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
  // Download, load and embed the catalog now, so the bar's first request does not wait on it. Failures are logged by the loader.
  index.current().then(
    (idx) => judge.warm(idx.choices).catch(() => {}), // warm() logs its failure.
    (err: unknown) => log.error("warm_up_skipped", { error: String(err) }),
  );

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
    // spellcheck off: on Linux, Chromium's spell checker downloads dictionaries from Google.
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win
    .loadFile(path.join(__dirname, "renderer", "popup.html"))
    // Started by the desktop's shortcut (`--toggle`) while not yet running: show the bar right away.
    .then(() => {
      if (process.argv.includes(TOGGLE_FLAG)) toggle();
    })
    .catch((err: unknown) => log.error("popup_load_failed", { error: String(err) }));
  win.on("blur", () => win.hide());
  // The bar drops any recording when it goes away.
  win.on("hide", () => win.webContents.send("hidden"));

  // The bar's page loads its own files only; anything else is cancelled and logged by host.
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (localPageUrl(details.url)) return callback({});
    log.warn("network_blocked", { host: hostOf(details.url), from: "renderer" });
    callback({ cancel: true });
  });

  // Electron grants every permission by default; the bar needs the microphone and nothing else.
  const barAudio = (contents: Electron.WebContents | null, permission: string, mediaTypes: readonly string[]): boolean =>
    contents === win.webContents && permission === "media" && mediaTypes.length > 0 && mediaTypes.every((t) => t === "audio");
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(barAudio(contents, permission, "mediaTypes" in details ? (details.mediaTypes ?? []) : [])),
  );
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    barAudio(contents, permission, details.mediaType ? [details.mediaType] : []),
  );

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
      const resolver = new Resolver(await index.current(), judge, () => memory.remembered, log, () => words.words);
      const result = await resolver.resolve(text);
      log.info("resolved", {
        requestId: id,
        offline: result.offline,
        judged: result.judged,
        items: result.resolutions.map((r) => ({ item: r.item, status: r.status, source: r.source, confidence: r.confidence, pick: r.options[0]?.label ?? null })),
      });
      updateTooltip();
      return { id, resolutions: result.resolutions, offline: result.offline };
    } catch (err) {
      log.error("resolve_failed", { requestId: id, error: String(err) });
      throw err;
    }
  });

  ipcMain.handle("launch", async (_event, request: LaunchRequest): Promise<LaunchOutcome[]> => {
    const idx = await index.current();
    const outcomes = launchAll(idx.fromWire(request.targets), chromeExe, log);
    const skip = new Set([...profileWords(idx.catalog.profiles), ...namingWords(idx.catalog.entries)]);
    for (const c of request.corrections) {
      const targets = idx.fromWire(c.targets);
      memory.remember(c.item, targets.map(toWire));
      // A picked page teaches the words its title leaves out ("brightspace" → the school's site).
      const lesson = learnFromPick(c.item, targets, skip);
      if (lesson) words.learn(lesson.words, lesson.host);
    }
    log.info("picked", { corrections: request.corrections.length, failed: outcomes.filter((o) => !o.ok).length });
    return outcomes;
  });

  ipcMain.handle("forget", (_event, item: string, learned: unknown) => {
    memory.forget(item);
    // From the renderer: accept only a list of strings.
    if (Array.isArray(learned)) words.forget(learned.filter((w): w is string => typeof w === "string"));
  });
  ipcMain.on("hide", () => win.hide());

  const voiceDir = voiceModelDir(dataDir);
  const voice = new VoiceEngine(() => spawnVoiceWorker(voiceDir), log, { timeoutMs: VOICE_TIMEOUT_MS, idleMs: VOICE_IDLE_MS });
  let voiceDownload: Promise<void> | null = null;
  app.on("will-quit", () => voice.stop());

  ipcMain.handle("voice:status", (): VoiceStatus => (voiceDownload ? "downloading" : modelReady(voiceDir) ? "ready" : "missing"));

  ipcMain.handle("voice:download", (): Promise<void> => {
    if (voiceDownload) return voiceDownload;
    log.info("voice_download_started", { dir: voiceDir });
    let shown = -1;
    const onProgress = (fraction: number): void => {
      const percent = Math.floor(fraction * PERCENT);
      if (percent === shown) return; // One message per percent, not per network chunk.
      shown = percent;
      if (!win.isDestroyed()) win.webContents.send("voice:progress", fraction);
    };
    voiceDownload = downloadModel(voiceDir, netFetch, onProgress)
      .then(
        () => log.info("voice_download_finished", {}),
        (err: unknown) => {
          log.error("voice_download_failed", { error: String(err) });
          throw err;
        },
      )
      .finally(() => {
        voiceDownload = null;
      });
    return voiceDownload;
  });

  ipcMain.on("voice:warm", () => {
    if (modelReady(voiceDir)) voice.warm();
  });

  ipcMain.handle("voice:transcribe", async (_event, samples: unknown): Promise<string> => {
    if (!(samples instanceof Float32Array) || samples.length > MAX_VOICE_SAMPLES) throw new Error("invalid recording");
    const started = Date.now();
    try {
      const text = await voice.transcribe(samples);
      log.info("voice_transcribed", { audioMs: Math.round((samples.length / SAMPLE_RATE) * MS_PER_SECOND), recogniseMs: Date.now() - started, chars: text.length });
      return text;
    } catch (err) {
      log.error("voice_failed", { stage: "recognise", error: String(err) });
      // Sizes looked right but the model would not load: drop damaged files so the next press offers a fresh download.
      if (String(err).includes(MODEL_LOAD_FAILED)) {
        await removeCorruptFiles(voiceDir).then(
          (removed) => log.warn("voice_model_checked", { removed }),
          (checkErr: unknown) => log.error("voice_model_check_failed", { error: String(checkErr) }),
        );
      }
      throw err;
    }
  });

  const tray = new Tray(trayIcon());
  function updateTooltip(): void {
    const status = [
      "matching on this device",
      hotkeyOk === null ? "shortcut set in desktop settings" : hotkeyOk ? config.hotkey : `${config.hotkey} is taken by another app`,
    ].join(" · ");
    tray.setToolTip(`Jev Launcher — ${status}`);
  }
  updateTooltip();

  // Gaze mode: off until the hotkey or the tray turns it on; never at login. The menu is rebuilt when
  // it turns on or off so the check mark follows.
  const gazeHotkey = config.gazeHotkey;
  const aimTest = process.argv.includes(AIM_TEST_FLAG);
  const gazeUi = {
    onChange: () => updateMenu(),
    // The overlay (and its pill) is gone once gaze mode turns off with an error; the tray's balloon
    // stays on this PC. Gaze mode never runs on Linux, so nothing to show there.
    notify: (text: string) => {
      if (platform === "win32") tray.displayBalloon({ title: "Gaze mode", content: text, iconType: "warning" });
    },
    barVisible: () => !win.isDestroyed() && win.isVisible(),
  };
  // Read once here: switching gazeMode takes a restart.
  const gaze: GazeMode = config.gazeMode === "icons" ? gazeController(dataDir, config, netFetch, log, aimTest, gazeUi) : cursorController(dataDir, config, netFetch, log, aimTest, gazeUi);
  // Both modes turn off on lock (the user's decision, 2026-09-29): the camera never runs behind the lock screen. Only
  // cursor mode reacts to the screens changing: a new layout would leave its calibration and overlays wrong.
  powerMonitor.on("lock-screen", () => gaze.locked());
  screen.on("display-added", () => gaze.displaysChanged?.());
  screen.on("display-removed", () => gaze.displaysChanged?.());
  screen.on("display-metrics-changed", () => gaze.displaysChanged?.());
  // Linux: not available yet (spec: Ubuntu), so no hotkey either.
  const registerGazeHotkey = (): boolean => {
    try {
      return globalShortcut.register(gazeHotkey, () => gaze.toggle());
    } catch {
      // Electron throws on an accelerator it can't parse ("Control+Alt+Foo", ""): a typo in the
      // config must not stop the launcher bar from starting.
      return false;
    }
  };
  const gazeHotkeyOk = platform === "win32" ? registerGazeHotkey() : null;
  if (gazeHotkeyOk === false) log.error("hotkey_unavailable", { hotkey: gazeHotkey });
  // Destroying the overlay is what releases the camera and microphone. Before Electron closes the
  // windows itself: the overlay reports any close it did not ask for as a failure (a notice at quit).
  app.on("before-quit", () => gaze.stop());

  const updateMenu = (): void =>
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `Open launcher (${config.hotkey})`, click: toggle },
        ...gazeMenuItems({ platform, on: gaze.on, hotkey: gazeHotkey, toggle: () => gaze.toggle(), recalibrate: () => gaze.recalibrate() }),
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
        {
          label: "Forget all corrections",
          click: () => {
            memory.clear();
            words.clear();
          },
        },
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
  updateMenu();
  tray.on("click", toggle);

  log.info("started", { platform, hotkey: config.hotkey, hotkeyOk, gazeHotkeyOk, gazeMode: config.gazeMode, browser: browser?.name ?? null, aimTest });
  // Gaze mode is Windows-only for now (see the tray item).
  if (aimTest && platform === "win32") gaze.toggle();
}

/**
 * On Linux, Chromium downloads a spell-check dictionary from Google as soon as a session exists, even
 * with `spellcheck: false` (seen in WSL 2026-09-26: `Dictionaries/en-US-10-1.bdic` from 1e100.net).
 * Every session is switched off at creation, before it can start that download.
 */
const NO_DICTIONARY_URL = "http://127.0.0.1:9/";
app.on("session-created", (created) => {
  created.setSpellCheckerEnabled(false);
  created.setSpellCheckerLanguages([]);
  created.setSpellCheckerDictionaryDownloadURL(NO_DICTIONARY_URL);
});
// Must run before the app is ready (Electron refuses it afterwards).
registerGazeScheme();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start().catch((err: unknown) => {
    process.stderr.write(`jev-launcher failed to start: ${String(err)}\n`);
    app.exit(1);
  });
}
