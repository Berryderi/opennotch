import { app, BrowserWindow, clipboard, desktopCapturer, globalShortcut, ipcMain, Menu, nativeImage, powerMonitor, safeStorage, screen, session, shell, Tray, utilityProcess, type NativeImage } from "electron";
import { existsSync, writeFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import os from "node:os";
import { spawn } from "node:child_process";
import path from "node:path";
import { autostartEntry, autostartFile, isAutostartEnabled, setAutostart } from "./core/autostart";
import { buildCatalog } from "./core/catalog";
import { findBrowser } from "./core/catalog/chrome";
import { CatalogIndex, toWire } from "./core/catalogIndex";
import { appDataDir, controlIdleMs, controlMode, gazeIdleMs, loadConfig, saveConfigPatch, type Config } from "./core/config";
import { OllamaBrain } from "./core/control/brain";
import { controlHelperScript } from "./core/control/helper";
import type { OpenResult } from "./core/control/executor";
import { decideOpen } from "./core/control/openChoice";
import { openablePath } from "./core/control/files";
import type { AiStatus, HomeState } from "./core/control/homeProtocol";
import { numberScreens, type ScreenInfo } from "./core/control/screens";
import { loadLlamaEmbedder } from "./core/llamaEmbedder";
import { type Embedder, LocalJudge, VectorCache } from "./core/localJudge";
import { MATCH_MODEL, matchModelDir, matchModelFile } from "./core/matchModel";
import { guardedFetch, hostOf, localPageUrl, mainUrlAllowed } from "./core/netGuard";
import { CloudKeyStore } from "./core/cloudKey";
import { type CloudChoice, SwitchingBrain } from "./core/agent/brainSwitch";
import { ClaudeToolBrain, claudeMessages } from "./core/agent/claudeToolBrain";
import { fitLongEdge } from "./core/agent/look";
import type { ToolImage } from "./core/agent/readTools";
import { CloudSpend } from "./core/agent/cloudSpend";
import { AGENT_LIMITS } from "./core/agent/loop";
import type { CloudNotice, CloudState } from "./home/cloudProtocol";
import { calibrationFile, loadCalibration, saveCalibration } from "./core/gaze/calibration";
import { cursorCalibrationFile, loadCursorCalibration, saveCursorCalibration } from "./core/gaze/cursorCalibration";
import { cursorHelperScript } from "./core/gaze/cursorHelper";
import type { CursorMainToPage, CursorPageToMain } from "./core/gaze/cursorProtocol";
import { layoutFrom, toRect, type Layout, type Rect } from "./core/screen/displays";
import { desktopIconsScript, readDesktopIcons, toPrimaryWindow } from "./core/gaze/icons";
import type { KeywordSet, KwsWorkerHandle } from "./core/gaze/keyword";
import { gazeMenuItems, type ControlKind } from "./core/gaze/menu";
import { FACE_MODEL, faceModelDir, kwsModelDir } from "./core/gaze/models";
import type { GazeRoots } from "./core/gaze/overlayRules";
import { browserCommand, launchAll, spawnDetached } from "./core/launch";
import { createLogger, type Logger } from "./core/log";
import { MemoryStore } from "./core/memory";
import { currentPlatform } from "./core/platform";
import { Refresher } from "./core/refresher";
import { learnFromPick, namingWords, profileWords } from "./core/relatedWords";
import { WordStore } from "./core/wordStore";
import { Resolver } from "./core/resolver";
import type { LaunchOutcome, LaunchRequest, ResolveReply, VoiceStatus } from "./core/types";
import { MAX_LISTEN_MS, MODEL_LOAD_FAILED, SAMPLE_RATE, VoiceEngine, type WorkerHandle } from "./core/voice";
import { ensureOllama, ollamaAppFile, VOICE_FLAG } from "./core/voiceButton";
import { downloadModel, modelReady, removeCorruptFiles, voiceModelDir, type VoiceModel } from "./core/voiceModel";
import { agentReadTools } from "./control/agentReadTools";
import type { UserFolders } from "./core/agent/actPaths";
import { agentActTools } from "./control/agentActTools";
import { agentPermTools } from "./control/agentPermTools";
import { agentMoreTools } from "./control/agentMoreTools";
import { AgentTimers, timerDueText } from "./core/agent/timers";
import { appSlots } from "./control/agentRunner";
import type { VoiceAgentDeps } from "./control/agentVoice";
import { Bridge } from "./control/bridge";
import { ControlMode, type VoiceWiring } from "./control/mode";
import { scrubError } from "./core/screen/scrub";
import { AGENT_CONTEXT_TOKENS, OllamaToolBrain } from "./core/agent/ollamaToolBrain";
import { controlOverlayPort } from "./control/overlay";
import { VoiceController, type VoiceControllerDeps } from "./control/voiceController";
import { GazeController, type GazeControllerDeps } from "./gaze/controller";
import { CursorController, type CursorControllerDeps } from "./gaze/cursorController";
import { aimWindowPort } from "./gaze/aimWindow";
import { spawnHelperProcess } from "./core/screen/helperProcess";
import { overlayPort, registerGazeScheme } from "./gaze/overlay";
import { createHomeWindow } from "./home/window";

const WINDOW_WIDTH = 720;
const WINDOW_HEIGHT = 340;
/** Where the bar sits, as a fraction of the screen height (upper third, like other launchers). */
const WINDOW_TOP_FRACTION = 0.22;
/** Passed by the Linux desktop shortcut: show or hide the bar. */
const TOGGLE_FLAG = "--toggle";
/** Opens the home window (where the control mode is chosen) once the app is up. */
const HOME_FLAG = "--home";
/** Starts gaze mode as the aim test once the app is up: Space for "open", no microphone, numbers saved to the logs folder. */
const AIM_TEST_FLAG = "--gaze-aim-test";
const TRAY_ICON_SIZE = 32;
const TRAY_DISC_RADIUS = 13;
/** Rebuild the catalog in the background when the bar opens and it is older than this, so pages visited today appear. */
const CATALOG_MAX_AGE_MS = 15 * 60_000;
/**
 * Recognising a phrase takes under 0.4 s, but the first one after start-up also waits for the model to load (6-7.6 s
 * measured, longer on a busy PC); this long means it is stuck. Too short would kill a slow load and start it over.
 */
const VOICE_TIMEOUT_MS = 30_000;
/** Slack over the bar's own cap before a recording is refused as malformed. */
const VOICE_SLACK_MS = 5_000;
const MS_PER_SECOND = 1000;
/** look_at_screen's JPEG quality: screen text stays sharp, and a picture is a few hundred KB, not megabytes of PNG. */
const LOOK_JPEG_QUALITY = 85;
const MAX_VOICE_SAMPLES = ((MAX_LISTEN_MS + VOICE_SLACK_MS) / MS_PER_SECOND) * SAMPLE_RATE;
const PERCENT = 100;
/** The first request after Ollama loads the model from disk takes several seconds; a stuck one is given up after this. */
const BRAIN_TIMEOUT_MS = 30_000;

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

/** One screen's picture at its own size (physical px), so it is neither cut nor scaled up; null when Windows gives none. */
async function screenPicture(shown: ScreenInfo): Promise<NativeImage | null> {
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: shown.bounds.w, height: shown.bounds.h } });
  const source = sources.find((s) => s.display_id === String(shown.id));
  return source && !source.thumbnail.isEmpty() ? source.thumbnail : null;
}

/**
 * look_at_screen's picture: the screen, or the window's part of it, scaled to LOOK_MAX_EDGE, as JPEG in memory.
 * Never written to disk or logged. The crop is in the screen's pixels, scaled to the picture Windows gave.
 */
async function lookPicture(shown: ScreenInfo, crop: Rect | null): Promise<ToolImage | null> {
  let picture = await screenPicture(shown);
  if (!picture) return null;
  if (crop) {
    const scale = picture.getSize().width / shown.bounds.w;
    picture = picture.crop({ x: Math.round(crop.x * scale), y: Math.round(crop.y * scale), width: Math.max(1, Math.round(crop.w * scale)), height: Math.max(1, Math.round(crop.h * scale)) });
  }
  const size = picture.getSize();
  const fit = fitLongEdge(size.width, size.height);
  if (fit.w !== size.width || fit.h !== size.height) picture = picture.resize({ width: fit.w, height: fit.h, quality: "best" });
  return picture.isEmpty() ? null : { mediaType: "image/jpeg", base64: picture.toJPEG(LOOK_JPEG_QUALITY).toString("base64") };
}

/** Every display for voice control: screen 1 is the main one, the rest follow left to right. Physical px, like the helper's. */
function currentScreens(): ScreenInfo[] {
  const primaryId = screen.getPrimaryDisplay().id;
  return numberScreens(
    screen.getAllDisplays().map((d) => ({
      id: d.id,
      primary: d.id === primaryId,
      bounds: toRect(screen.dipToScreenRect(null, d.bounds)),
      work: toRect(screen.dipToScreenRect(null, d.workArea)),
    })),
  );
}

/** Cursor mode's real parts: an overlay per display, the pointer helper, the keyword worker (six phrases, or none when voice control sends the commands), pinned downloads. */
function cursorController(
  dataDir: string,
  config: Config,
  netFetch: typeof fetch,
  log: Logger,
  aimTest: boolean,
  ui: Pick<CursorControllerDeps, "onChange" | "notify" | "barVisible">,
  commands: "keywords" | "external" = "keywords",
): CursorController {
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
    // Always click-through (aimTest false: the aim windows are separate); the tracker alone gets the camera, and the microphone unless this is the aim test
    // or voice control owns the microphone (its own page, its own session).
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
        audio: !aimTest && commands === "keywords",
      }),
    aimTest,
    commands,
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
  // The local AI's loopback address passes too, only while voiceAi is on and only on the configured port; and the
  // Claude Messages endpoint, only while the cloud brain is on (chosen in the home window and a key saved).
  // The Claude API key: encrypted with Windows (safeStorage, DPAPI) in the data folder, never in config.json or a log.
  const cloudKey = new CloudKeyStore(
    path.join(dataDir, "claude-key.bin"),
    { available: () => safeStorage.isEncryptionAvailable(), encrypt: (text) => safeStorage.encryptString(text), decrypt: (data) => safeStorage.decryptString(data) },
    log,
  );
  const cloudSpend = CloudSpend.load(path.join(dataDir, "cloud-spend.json"), log, Date.now);
  const cloudBrainOn = (): boolean => config.voiceAi && config.voiceAgent && config.voiceAgentBrain === "claude" && cloudKey.has();
  const netFetch = guardedFetch((url) => mainUrlAllowed(url, { voiceAi: config.voiceAi, voiceAiPort: config.voiceAiPort, cloudBrain: cloudBrainOn() }), log, globalThis.fetch.bind(globalThis));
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
  // Set once voice control exists, further down.
  let onVoiceFlag = (): void => {};
  app.on("second-instance", (_event, argv) => (argv.includes(VOICE_FLAG) ? onVoiceFlag() : argv.includes(HOME_FLAG) ? showHome() : toggle()));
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
  const voice = new VoiceEngine(() => spawnVoiceWorker(voiceDir), log, { timeoutMs: VOICE_TIMEOUT_MS });
  let voiceDownload: Promise<void> | null = null;
  app.on("will-quit", () => voice.stop());

  ipcMain.handle("voice:status", (): VoiceStatus => (voiceDownload ? "downloading" : modelReady(voiceDir) ? "ready" : "missing"));

  /** Told when the speech model starts or stops downloading, so the home window's row follows. */
  let onVoiceDownloadChange: () => void = () => {};
  /** One download at a time, shared by the bar's page and voice control. */
  const startVoiceDownload = (onProgress: (fraction: number) => void = () => {}): Promise<void> => {
    if (voiceDownload) return voiceDownload;
    log.info("voice_download_started", { dir: voiceDir });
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
        onVoiceDownloadChange();
      });
    onVoiceDownloadChange();
    return voiceDownload;
  };

  ipcMain.handle("voice:download", (): Promise<void> => {
    let shown = -1;
    return startVoiceDownload((fraction) => {
      const percent = Math.floor(fraction * PERCENT);
      if (percent === shown) return; // One message per percent, not per network chunk.
      shown = percent;
      if (!win.isDestroyed()) win.webContents.send("voice:progress", fraction);
    });
  });

  ipcMain.on("voice:warm", () => {
    if (modelReady(voiceDir)) voice.warm();
  });

  /** A recognition failed: logged, and a model that will not load has its damaged files dropped so the next try can download fresh ones. */
  const recogniseFailed = async (err: unknown): Promise<void> => {
    log.error("voice_failed", { stage: "recognise", error: String(err) });
    // Sizes looked right but the model would not load: drop damaged files so the next press offers a fresh download.
    if (String(err).includes(MODEL_LOAD_FAILED)) {
      await removeCorruptFiles(voiceDir).then(
        (removed) => log.warn("voice_model_checked", { removed }),
        (checkErr: unknown) => log.error("voice_model_check_failed", { error: String(checkErr) }),
      );
    }
  };

  ipcMain.handle("voice:transcribe", async (_event, samples: unknown): Promise<string> => {
    if (!(samples instanceof Float32Array) || samples.length > MAX_VOICE_SAMPLES) throw new Error("invalid recording");
    const started = Date.now();
    try {
      const text = await voice.transcribe(samples);
      log.info("voice_transcribed", { audioMs: Math.round((samples.length / SAMPLE_RATE) * MS_PER_SECOND), recogniseMs: Date.now() - started, chars: text.length });
      return text;
    } catch (err) {
      await recogniseFailed(err);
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

  // Control mode (voice control or the head pointer): off until the hotkey or the tray turns it on; never at login.
  // The menu is rebuilt when it turns on or off so the check mark follows.
  const gazeHotkey = config.gazeHotkey;
  const aimTest = process.argv.includes(AIM_TEST_FLAG);
  const gazeUi = {
    onChange: () => controlChanged(),
    // The overlay (and its pill) is gone once a mode turns off with an error; the tray's balloon
    // stays on this PC. These modes never run on Linux, so nothing to show there.
    notify: (text: string) => {
      if (platform === "win32") tray.displayBalloon({ title: "Gaze mode", content: text, iconType: "warning" });
    },
    barVisible: () => !win.isDestroyed() && win.isVisible(),
  };

  // ----- voice control's real parts -----
  const profileDir = os.homedir();
  const every = (ms: number, fn: () => void): (() => void) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  };
  const after = (ms: number, fn: () => void): (() => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  };
  /** The voice controller made last: a timer that comes due shows on its pill when voice control is on. */
  let latestVoice: VoiceController | null = null;
  /** The agent's timers, for the whole app (a timer outlives a voice session); in memory, so lost when the launcher quits. */
  const agentTimers = new AgentTimers({
    now: Date.now,
    after,
    due: (timer) => {
      // The words are the owner's own (the loop's rule), shown here only: never logged.
      const text = timerDueText(timer);
      if (platform === "win32") tray.displayBalloon({ title: "Reminder", content: text });
      latestVoice?.announce(text);
      log.info("agent_timer_due", {});
    },
  });
  // The local AI, built when first needed and again if the port or model in the settings changed.
  let brain: { key: string; value: OllamaBrain } | null = null;
  const voiceBrain = (): OllamaBrain | null => {
    if (!config.voiceAi) return null;
    const key = `${config.voiceAiPort}/${config.voiceAiModel}/${config.voiceAgent}`;
    if (brain?.key !== key) {
      // With the agent on, every call uses the agent's context size: Ollama reloads the model when it changes.
      const contextTokens = config.voiceAgent ? { contextTokens: AGENT_CONTEXT_TOKENS } : {};
      brain = { key, value: new OllamaBrain({ port: config.voiceAiPort, model: config.voiceAiModel, fetch: netFetch, timeoutMs: BRAIN_TIMEOUT_MS, log, now: Date.now, ...contextTokens }) };
    }
    return brain.value;
  };
  let agentBrain: { key: string; value: OllamaToolBrain } | null = null;
  /** Where Windows keeps the user's six folders (OneDrive may have moved them): the agent's folder tools stay inside. */
  const userFolders = (): UserFolders => ({
    desktop: app.getPath("desktop"),
    documents: app.getPath("documents"),
    downloads: app.getPath("downloads"),
    pictures: app.getPath("pictures"),
    music: app.getPath("music"),
    videos: app.getPath("videos"),
  });
  const localAgentBrain = (): OllamaToolBrain => {
    const key = `${config.voiceAiPort}/${config.voiceAiModel}`;
    if (agentBrain?.key !== key) {
      agentBrain = { key, value: new OllamaToolBrain({ port: config.voiceAiPort, model: config.voiceAiModel, fetch: netFetch, timeoutMs: BRAIN_TIMEOUT_MS, log, now: Date.now }) };
    }
    return agentBrain.value;
  };
  /** Bumped when the key is saved or removed, so the cloud brain is rebuilt with the new one. */
  let cloudKeyVersion = 0;
  let cloudBrain: { key: string; value: ClaudeToolBrain } | null = null;
  /** The cloud brain for this request, or why the local model answers (brief cloud-brain). Read at each request. */
  const cloudChoice = (): CloudChoice => {
    if (!cloudBrainOn()) return config.voiceAgentBrain === "claude" && !cloudKey.has() ? { off: "no_key" } : { off: "setting" };
    const apiKey = cloudKey.read();
    if (apiKey === null) return { off: "no_key" };
    const key = `${config.voiceAgentCloudModel}/${cloudKeyVersion}`;
    if (cloudBrain?.key !== key) {
      cloudBrain = {
        key,
        value: new ClaudeToolBrain({
          messages: claudeMessages(apiKey, netFetch),
          model: config.voiceAgentCloudModel,
          timeoutMs: AGENT_LIMITS.maxMs,
          log,
          now: Date.now,
          spent: (usd) => {
            cloudSpend.add(usd);
            pushCloud();
          },
        }),
      };
    }
    return { brain: cloudBrain.value };
  };
  const agentBrainSwitch = new SwitchingBrain({
    local: { next: (req) => localAgentBrain().next(req) },
    cloud: cloudChoice,
    spend: cloudSpend,
    dailyUsd: () => config.voiceAgentCloudDailyUsd,
    log,
  });
  /** The PC agent for voice control: config voiceAgent (on by default) and the local AI on. Read at each turn-on. */
  const voiceAgent = (): VoiceAgentDeps | null => {
    if (!config.voiceAi || !config.voiceAgent) return null;
    return {
      brain: agentBrainSwitch,
      // One set of runners per voice session, on its helper and its own executor (risky-click confirm and stop).
      slots: (helper, executor) =>
        appSlots({
          read: agentReadTools({ helper, apps: async () => (await index.current()).catalog.entries, screens: currentScreens, log }),
          act: agentActTools({ executor, helper, screens: currentScreens, folders: userFolders, log }),
          perm: agentPermTools({ helper, folders: userFolders, log }),
          more: agentMoreTools({
            openUrl: (url, profileDir) => {
              try {
                spawnDetached(browserCommand(url, chromeExe, profileDir), () => log.error("control_spawn_failed", {}));
                return true;
              } catch {
                return false;
              }
            },
            profiles: async () => (await index.current()).catalog.profiles,
            clipboard: {
              // No text but something there (an image, copied files): not text, rather than "empty".
              read: async () => {
                const text = await clipboard.readText();
                if (text !== "") return { kind: "text", text };
                return (await clipboard.read()).some((item) => item.types.length > 0) ? { kind: "other" } : { kind: "text", text };
              },
              write: (text) => clipboard.writeText(text),
            },
            folders: userFolders,
            helper,
            timers: agentTimers,
            shutdown: (restart) =>
              new Promise<boolean>((resolve) => {
                // By full path (no PATH lookup); "/t 0" does not force apps closed (a longer wait implies /f).
                const child = spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "shutdown.exe"), [restart ? "/r" : "/s", "/t", "0"], { detached: true, stdio: "ignore" });
                child.once("spawn", () => (child.unref(), resolve(true)));
                child.once("error", () => resolve(false));
              }),
            // Only ever one of SETTINGS_PAGES' fixed addresses (the runner looks it up; the model names a page).
            openSettings: (uri) => shell.openExternal(uri).then(() => true, () => false),
            screens: currentScreens,
            now: () => new Date(),
            captureScreen: async (shown) => (await screenPicture(shown))?.toPNG() ?? null,
            // Only while Claude answers this request; the local model is never even shown the tool.
            cloudBrainAnswering: () => agentBrainSwitch.onCloud,
            lookAt: lookPicture,
            log,
          }),
          commands: config.voiceAgentCommands,
        }),
    };
  };
  /**
   * "open X": the launcher's own matcher and memory; a sure match (green, or a remembered pick) is launched, an unsure
   * one offers its readings and a pick is remembered like a pick in the bar. What was said is never logged.
   */
  const openForVoice = async (what: string, pick?: number): Promise<OpenResult> => {
    try {
      const resolver = new Resolver(await index.current(), judge, () => memory.remembered, log, () => words.words);
      const { resolutions } = await resolver.resolve(what);
      const decision = decideOpen(resolutions, pick);
      if (decision.kind === "none") return { status: "none" };
      if (decision.kind === "unsure") return { status: "unsure", choices: decision.choices };
      const { targets, taught } = decision;
      if (taught) memory.remember(taught.item, taught.targets.map(toWire));
      // launchAll logs the entry ids it opens; a quiet logger keeps what was opened (what was said) out of the voice session's log lines.
      const quiet: Logger = { info: () => {}, warn: (event) => log.warn(event, {}), error: (event) => log.error(event, {}) };
      const outcomes = launchAll(targets, chromeExe, quiet, (cmd) => spawnDetached(cmd, () => log.error("control_spawn_failed", {})));
      const launched = outcomes.filter((o) => o.ok).length;
      log.info("control_open", { items: resolutions.length, launched, failed: outcomes.length - launched });
      const inBrowser = targets.every((t) => t.entry.launch.type === "website" || t.entry.launch.type === "page");
      return launched > 0 ? { status: "launched", count: launched, inBrowser } : { status: "failed" };
    } catch (err) {
      log.error("control_open_failed", { error: String(err) });
      return { status: "failed" };
    }
  };
  /**
   * A file or folder a voice search found: checked again here (type, still there, file or folder as the index said),
   * then handed to Windows to open with its default app. The path is never logged.
   */
  const openFileForVoice = async (filePath: string, folder: boolean): Promise<OpenResult> => {
    try {
      if (!openablePath(filePath, folder)) return { status: "none" };
      // lstat: a link is refused rather than followed to whatever it points at.
      const stat = await lstat(filePath).catch(() => null);
      if (!stat || stat.isDirectory() !== folder || stat.isSymbolicLink()) return { status: "none" };
      spawnDetached({ file: "explorer.exe", args: [filePath] }, () => log.error("control_spawn_failed", {}));
      log.info("control_open_file", { folder });
      return { status: "launched", count: 1, inBrowser: false };
    } catch (err) {
      log.error("control_open_failed", { error: String(err) });
      return { status: "failed" };
    }
  };
  const voiceController = (wiring: VoiceWiring): VoiceController => {
    const roots = gazeRoots(dataDir);
    const deps: VoiceControllerDeps = {
      log,
      profileDir,
      now: Date.now,
      every,
      after,
      // Read when used, so a change made in the home window or the settings file applies at the next turn-on.
      get hotkey() {
        return config.gazeHotkey;
      },
      get idleMs() {
        return controlIdleMs(config);
      },
      head: wiring.head,
      screens: currentScreens,
      createOverlay: (info, role, onFailed) => {
        const display = screen.getAllDisplays().find((d) => d.id === info.id);
        if (!display) throw new Error("display not found");
        const port = controlOverlayPort({ log, roots, profileDir, bounds: display.bounds, role, onFailed });
        return { ...port, scale: display.scaleFactor };
      },
      spawnHelper: () => spawnHelperProcess(controlHelperScript(app.getAppPath()), process.pid, log, profileDir, "control_helper"),
      transcribe: async (samples) => {
        try {
          return await voice.transcribe(samples);
        } catch (err) {
          await recogniseFailed(err);
          throw err;
        }
      },
      speechModel: { ready: () => modelReady(voiceDir), download: () => startVoiceDownload(), warm: () => voice.warm() },
      get brain() {
        return voiceBrain();
      },
      open: openForVoice,
      openFile: openFileForVoice,
      pointerCommand: wiring.pointerCommand,
      cancelPointerCue: wiring.cancelPointerCue,
      showHelp: () => showHome("help"),
      barVisible: gazeUi.barVisible,
      onChange: wiring.onChange,
      notify: (text) => {
        if (platform === "win32") tray.displayBalloon({ title: "Voice control", content: text, iconType: "warning" });
      },
      get wakeWord() {
        return config.voiceWakeWord ?? null;
      },
      get agent() {
        return voiceAgent();
      },
    };
    latestVoice = new VoiceController(deps);
    return latestVoice;
  };

  const control = new ControlMode({
    log,
    mode: () => controlMode(config),
    gazeMode: () => config.gazeMode,
    makeVoice: voiceController,
    makeCursor: (hooks) => cursorController(dataDir, config, netFetch, log, false, { ...gazeUi, onChange: hooks.onChange }, "external"),
    makeIcons: (hooks) => gazeController(dataDir, config, netFetch, log, false, { ...gazeUi, onChange: hooks.onChange }),
    onChange: () => controlChanged(),
  });
  // The aim test is the head pointer alone, with keywords off as before; every other run goes through the coordinator.
  const aimTestController = (): GazeMode =>
    config.gazeMode === "icons" ? gazeController(dataDir, config, netFetch, log, true, gazeUi) : cursorController(dataDir, config, netFetch, log, true, gazeUi);
  const gaze: GazeMode = aimTest ? aimTestController() : control;
  // Both modes turn off on lock (the user's decision, 2026-09-29): the camera and microphone never run behind the lock screen.
  // The screens changing turns them off too: a new layout would leave screen numbers, calibration and overlays wrong.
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

  // ----- the PocketNotch bridge (off unless bridgeEnabled; contract: pocketnotch-jev-contract.md) -----
  if (config.bridgeEnabled && !aimTest) {
    const bridgeVoice = (): VoiceController => control.voiceForBridge() as VoiceController; // makeVoice above builds only VoiceControllers
    const bridge = new Bridge({
      log,
      dir: dataDir,
      port: config.bridgePort,
      voiceOn: () => control.on,
      speechReady: () => modelReady(voiceDir),
      inject: (samples) => bridgeVoice().inject(samples),
      scrub: (text) => scrubError(text, "", profileDir),
    });
    bridge.start().catch((err: unknown) => log.error("bridge_start_failed", { error: scrubError(String(err), "", profileDir) }));
    // Closed and bridge.json deleted at quit, so no stale token is left on disk.
    app.on("will-quit", () => void bridge.stop());
  }

  // ----- the home window: pick a mode, see what is ready -----
  let aiStatus: AiStatus = "checking";
  const homeState = (): HomeState => ({
    mode: controlMode(config),
    chosen: config.controlMode !== undefined,
    on: gaze.on,
    hotkey: gazeHotkey,
    ai: { enabled: config.voiceAi, status: aiStatus, model: config.voiceAiModel },
    speech: voiceDownload ? "downloading" : modelReady(voiceDir) ? "ready" : "missing",
    platformSupported: platform === "win32",
  });
  const home = createHomeWindow({ log, onClosed: () => {} });
  /** The cloud brain section's state: whether a key is saved, never the key. `notice` answers a Save or Remove once. */
  const cloudState = (notice: CloudNotice | null = null): CloudState => ({
    brain: config.voiceAgentBrain,
    hasKey: cloudKey.has(),
    canStore: safeStorage.isEncryptionAvailable(),
    model: config.voiceAgentCloudModel,
    spentUsd: cloudSpend.today(),
    dailyUsd: config.voiceAgentCloudDailyUsd,
    notice,
  });
  function pushCloud(notice: CloudNotice | null = null): void {
    home.sendCloud(cloudState(notice));
  }
  const pushHome = (): void => {
    home.send(homeState());
    pushCloud();
  };
  /** Looks up whether the local AI is usable, for the home window's row. Never blocks a command. */
  const refreshAi = (): void => {
    const ai = voiceBrain();
    aiStatus = ai ? "checking" : "off";
    pushHome();
    if (!ai) return;
    ai.status().then(
      (status) => {
        aiStatus = status.ok ? "ready" : status.reason;
        pushHome();
      },
      () => {
        aiStatus = "unreachable";
        pushHome();
      },
    );
  };
  const showHome = (section?: "help"): void => {
    refreshAi();
    home.show(section);
  };
  /** The settings the home window changes: written to config.json (other keys untouched) and kept in memory. */
  const saveSetting = (patch: Partial<Config>): void => {
    if (saveConfigPatch(dataDir, patch, log)) config = { ...config, ...patch };
    controlChanged();
  };
  onVoiceDownloadChange = () => pushHome();
  home.on("home:set-mode", ({ mode }) => {
    // The mode that is running turns off first; the new one starts at the next toggle.
    gaze.stop();
    saveSetting({ controlMode: mode });
  });
  home.on("home:set-ai", ({ enabled }) => {
    // Unload first: once voiceAi is saved as false the net guard refuses the loopback call that frees the model.
    if (!enabled) brain?.value.unload().catch(() => log.warn("control_brain_unload_failed", {}));
    saveSetting({ voiceAi: enabled });
    refreshAi();
  });
  home.on("home:toggle", () => gaze.toggle());
  home.on("home:download-speech", () => {
    startVoiceDownload().catch(() => {}); // startVoiceDownload has logged the failure; the row goes back to "missing".
  });
  home.on("home:open-settings", () => void shell.openPath(loaded.file));
  home.onCloud("home:cloud-set", ({ enabled }) => saveSetting({ voiceAgentBrain: enabled ? "claude" : "local" }));
  home.onCloud("home:cloud-key-save", ({ key }) => {
    const result = cloudKey.save(key);
    if (result === "saved") cloudKeyVersion += 1;
    pushCloud(result);
  });
  home.onCloud("home:cloud-key-remove", () => {
    const removed = cloudKey.remove();
    cloudKeyVersion += 1;
    pushCloud(removed ? "removed" : "failed");
  });

  /** The mode turned on or off, or a setting changed: the tray and the home window follow. */
  function controlChanged(): void {
    updateMenu();
    pushHome();
  }
  const menuKind = (): ControlKind => (aimTest || controlMode(config) === "head" ? (config.gazeMode === "icons" ? "icons" : "head") : "voice");

  const updateMenu = (): void =>
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `Open launcher (${config.hotkey})`, click: toggle },
        ...gazeMenuItems({ platform, on: gaze.on, hotkey: gazeHotkey, kind: menuKind(), toggle: () => gaze.toggle(), recalibrate: () => gaze.recalibrate(), openHome: () => showHome() }),
        { type: "separator" },
        {
          label: "Refresh app list and settings",
          click: () => {
            config = loadConfig(dataDir, log).config;
            index.refreshNow();
            controlChanged();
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

  log.info("started", { platform, hotkey: config.hotkey, hotkeyOk, gazeHotkeyOk, gazeMode: config.gazeMode, controlMode: controlMode(config), browser: browser?.name ?? null, aimTest });
  // Control modes are Windows-only for now (see the tray item).
  if (aimTest && platform === "win32") gaze.toggle();
  /**
   * The "Jev Voice" shortcut: voice control on (chosen as the mode if it was not), with Ollama started first if it is
   * not running. Already on: left on. A second click while this runs is ignored.
   */
  let voiceStarting = false;
  const startVoiceFromShortcut = async (): Promise<void> => {
    if (platform !== "win32" || aimTest || voiceStarting) return;
    voiceStarting = true;
    try {
      if (controlMode(config) !== "voice" && gaze.on) gaze.stop();
      if (config.controlMode !== "voice") saveSetting({ controlMode: "voice" });
      const ai = voiceBrain();
      if (ai) {
        const outcome = await ensureOllama({
          reachable: async () => {
            const status = await ai.status();
            return status.ok || status.reason !== "unreachable";
          },
          appExists: (file) => existsSync(file),
          spawn: (file) => spawnDetached({ file, args: [] }, () => log.error("voice_shortcut_ai_spawn_failed", {})),
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          onStarting: () => tray.displayBalloon({ title: "Voice control", content: "Starting the local AI. Voice control turns on in a few seconds." }),
          appFile: ollamaAppFile(),
          port: config.voiceAiPort,
        });
        log.info("voice_shortcut_ai", { outcome });
      }
      if (!gaze.on) gaze.toggle();
    } catch (err) {
      log.error("voice_shortcut_failed", { error: String(err) });
    } finally {
      voiceStarting = false;
    }
  };
  onVoiceFlag = () => void startVoiceFromShortcut();
  if (process.argv.includes(VOICE_FLAG)) onVoiceFlag();
  // First start (no mode chosen yet), or asked for: the home window. The voice shortcut chooses the mode itself.
  else if (process.argv.includes(HOME_FLAG) || (platform === "win32" && !aimTest && config.controlMode === undefined)) showHome();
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
