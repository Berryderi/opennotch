// Jev inside OpenNotch (Andrei, 2026-11-29: "that whole jev launcher thing should be a FUNCTION of pocketnotch").
// The OpenNotch desktop app's main process starts this engine. PHONE ONLY: commands arrive as audio over the bridge
// (127.0.0.1, token in <dataDir>/bridge.json), the PC acts, the replies go back to the phone. Nothing else: no launcher
// bar, no hotkeys, no home window, no head pointer, no tray menu, no on-screen pills, and never the PC microphone.
// Built from main.ts's wiring (jev-launcher 0351a21); what is left out is said where it was.
import { app, clipboard, desktopCapturer, powerMonitor, safeStorage, screen, shell, utilityProcess, type NativeImage } from "electron";
import { cp, lstat, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { buildCatalog } from "./core/catalog";
import { findBrowser } from "./core/catalog/chrome";
import { CatalogIndex, toWire } from "./core/catalogIndex";
import { controlIdleMs, loadConfig, setAgentBrain, type Config } from "./core/config";
import { OllamaBrain } from "./core/control/brain";
import { controlHelperScript } from "./core/control/helper";
import type { OpenResult } from "./core/control/executor";
import { decideOpen } from "./core/control/openChoice";
import { openablePath } from "./core/control/files";
import { numberScreens, type ScreenInfo } from "./core/control/screens";
import { loadLlamaEmbedder } from "./core/llamaEmbedder";
import { type Embedder, LocalJudge, VectorCache } from "./core/localJudge";
import { MATCH_MODEL, matchModelDir, matchModelFile } from "./core/matchModel";
import { guardedFetch, mainUrlAllowed } from "./core/netGuard";
import { CloudKeyStore, type SaveResult } from "./core/cloudKey";
import { SpeechFetch, speechWaitText } from "./core/speechFetch";
import { type CloudChoice, SwitchingBrain } from "./core/agent/brainSwitch";
import { ClaudeToolBrain, claudeMessages } from "./core/agent/claudeToolBrain";
import { fitLongEdge } from "./core/agent/look";
import type { ToolImage } from "./core/agent/readTools";
import { CloudSpend } from "./core/agent/cloudSpend";
import { AGENT_LIMITS } from "./core/agent/loop";
import { toRect, type Rect } from "./core/screen/displays";
import { browserCommand, launchAll, spawnDetached, startDetached } from "./core/launch";
import { createLogger, type Logger } from "./core/log";
import { MemoryStore } from "./core/memory";
import { currentPlatform } from "./core/platform";
import { Refresher } from "./core/refresher";
import { WordStore } from "./core/wordStore";
import { Resolver } from "./core/resolver";
import { MODEL_LOAD_FAILED, VoiceEngine, type WorkerHandle } from "./core/voice";
import { ensureOllama, ollamaAppFile } from "./core/voiceButton";
import { downloadModel, modelReady, removeCorruptFiles, voiceModelDir } from "./core/voiceModel";
import { agentReadTools } from "./control/agentReadTools";
import type { UserFolders } from "./core/agent/actPaths";
import { agentActTools } from "./control/agentActTools";
import { agentPermTools } from "./control/agentPermTools";
import { agentMoreTools } from "./control/agentMoreTools";
import { AgentWrites } from "./control/agentWrites";
import { AgentTimers, timerDueText } from "./core/agent/timers";
import { appSlots } from "./control/agentRunner";
import type { VoiceAgentDeps } from "./control/agentVoice";
import { Bridge, BRIDGE_FILE } from "./control/bridge";
import { scrubError } from "./core/screen/scrub";
import { AGENT_CONTEXT_TOKENS, OllamaToolBrain } from "./core/agent/ollamaToolBrain";
import { VoiceController, type VoiceControllerDeps, type VoiceOverlayPort } from "./control/voiceController";
import { spawnHelperProcess } from "./core/screen/helperProcess";

/** Same limits as main.ts (see there for why). */
const CATALOG_MAX_AGE_MS = 15 * 60_000;
const VOICE_TIMEOUT_MS = 30_000;
const LOOK_JPEG_QUALITY = 85;
const BRAIN_TIMEOUT_MS = 30_000;
/** Due reminders kept for the PC page to take, the oldest dropped first. */
const MAX_NOTICES = 10;

/**
 * What is copied from the old jev-launcher data folder on first start (Andrei: "copy in, keep originals"). Not copied:
 * claude-key.bin (Windows ties its encryption to the jev-launcher app, so OpenNotch can't read it: Andrei pastes the
 * key once), bridge.json (a live token), the head pointer's files, logs, and Electron's own folders.
 */
const COPIED_FROM_JEV = ["config.json", "memory.json", "words.json", "usage.json", "cloud-spend.json", "match", "voice", "my-voice"];
const COPY_MARKER = "copied-from-jev-launcher.json";

export interface EngineOptions {
  /** Jev's data folder inside OpenNotch's (settings, memory, models, logs, bridge.json). */
  dataDir: string;
  /** The old jev-launcher data folder to copy the setup from on first start; null: start fresh. */
  copyFrom: string | null;
  /** The jev/ folder: resources/control-helper.ps1 is under it. */
  jevRoot: string;
  /** A short notice for Andrei (the tray balloon): a reminder came due, or voice control had to stop. */
  notify(title: string, text: string): void;
}

export interface JevEngine {
  /** Where the bridge writes {port, token}: OpenNotch's server reads it (JEV_BRIDGE_FILE). */
  readonly bridgeFile: string;
  /** Whether a Claude key is saved and readable: never the key itself. */
  hasClaudeKey(): boolean;
  /** Saves a pasted Claude key, encrypted by Windows for this app. "invalid" when it isn't shaped like one. */
  saveClaudeKey(pasted: string): SaveResult;
  removeClaudeKey(): boolean;
  stop(): Promise<void>;
}

/** Copies Andrei's Jev setup in once; the originals stay where they are. Logged by name only. */
async function copySetup(from: string, to: string, log: Logger): Promise<void> {
  if (existsSync(path.join(to, COPY_MARKER)) || !existsSync(from)) return;
  const copied: string[] = [];
  for (const name of COPIED_FROM_JEV) {
    const source = path.join(from, name);
    if (!existsSync(source)) continue;
    try {
      // force false: anything already in OpenNotch's folder wins over the old copy.
      await cp(source, path.join(to, name), { recursive: true, force: false, errorOnExist: false });
      copied.push(name);
    } catch (err) {
      log.error("jev_setup_copy_failed", { name, error: scrubError(String(err), "", os.homedir()) });
    }
  }
  await writeFile(path.join(to, COPY_MARKER), JSON.stringify({ at: new Date().toISOString(), copied }, null, 2));
  log.info("jev_setup_copied", { copied });
}

/** The speech worker as a separate process, so a crash or a stuck decode can't take OpenNotch down. */
function spawnVoiceWorker(modelDir: string): WorkerHandle {
  const child = utilityProcess.fork(path.join(__dirname, "voiceWorker.js"), [modelDir], { serviceName: "OpenNotch Jev voice", stdio: "ignore" });
  return {
    postMessage: (message) => child.postMessage(message),
    onMessage: (callback) => child.on("message", callback),
    onExit: (callback) => child.on("exit", callback),
    kill: () => void child.kill(),
  };
}

function localEmbedder(dataDir: string, netFetch: typeof fetch, log: Logger): () => Promise<Embedder> {
  return async () => {
    const started = Date.now();
    await downloadModel(matchModelDir(dataDir), netFetch, () => {}, MATCH_MODEL);
    const embedder = await loadLlamaEmbedder(matchModelFile(dataDir));
    log.info("match_model_ready", { ms: Date.now() - started });
    return embedder;
  };
}

async function screenPicture(shown: ScreenInfo): Promise<NativeImage | null> {
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: shown.bounds.w, height: shown.bounds.h } });
  const source = sources.find((s) => s.display_id === String(shown.id));
  return source && !source.thumbnail.isEmpty() ? source.thumbnail : null;
}

/** look_at_screen's picture (Claude only), as in main.ts: in memory, never written or logged. */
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

/**
 * Phone only: voice control's pages are never opened. Each "page" is ready at once and drops what it is sent, so no
 * window appears on any screen and no page can ever open the microphone.
 */
function noPage(): VoiceOverlayPort {
  return {
    send: () => {},
    on: (channel, listener) => {
      if (channel === "control:ready") setImmediate(() => listener({}));
    },
    close: () => {},
  };
}

/** Starts Jev's engine. Call after app.whenReady(). */
export async function startJevEngine(options: EngineOptions): Promise<JevEngine> {
  const { dataDir } = options;
  await mkdir(dataDir, { recursive: true });
  const log = createLogger(path.join(dataDir, "logs"));
  if (options.copyFrom) await copySetup(options.copyFrom, dataDir, log);
  const loaded = loadConfig(dataDir, log);
  const config: Config = loaded.config;
  const memory = MemoryStore.load(path.join(dataDir, "memory.json"), log);
  const words = WordStore.load(path.join(dataDir, "words.json"), log);
  const cloudKey = new CloudKeyStore(
    path.join(dataDir, "claude-key.bin"),
    { available: () => safeStorage.isEncryptionAvailable(), encrypt: (text) => safeStorage.encryptString(text), decrypt: (data) => safeStorage.decryptString(data) },
    log,
  );
  const cloudSpend = CloudSpend.load(path.join(dataDir, "cloud-spend.json"), log, Date.now);
  const cloudBrainOn = (): boolean => config.voiceAi && config.voiceAgent && config.voiceAgentBrain === "claude" && cloudKey.has();
  // Jev's network guard, for Jev's own requests only. Unlike main.ts, the global fetch is left alone: OpenNotch's
  // main process uses it for its own server. Every Jev part that goes online is handed netFetch (none calls fetch()).
  const netFetch = guardedFetch((url) => mainUrlAllowed(url, { voiceAi: config.voiceAi, voiceAiPort: config.voiceAiPort, cloudBrain: cloudBrainOn() }), log, globalThis.fetch.bind(globalThis));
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
  index.current().then(
    (idx) => judge.warm(idx.choices).catch(() => {}),
    (err: unknown) => log.error("warm_up_skipped", { error: String(err) }),
  );

  const voiceDir = voiceModelDir(dataDir);
  const voice = new VoiceEngine(() => spawnVoiceWorker(voiceDir), log, { timeoutMs: VOICE_TIMEOUT_MS });
  const after = (ms: number, fn: () => void): (() => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  };
  const speech = new SpeechFetch({
    ready: () => modelReady(voiceDir),
    download: (onProgress) => downloadModel(voiceDir, netFetch, onProgress),
    after,
    log,
  });
  const recogniseFailed = async (err: unknown): Promise<void> => {
    log.error("voice_failed", { stage: "recognise", error: String(err) });
    if (String(err).includes(MODEL_LOAD_FAILED)) {
      await speech.repair(() =>
        removeCorruptFiles(voiceDir).then(
          (removed) => log.warn("voice_model_checked", { removed }),
          (checkErr: unknown) => log.error("voice_model_check_failed", { error: String(checkErr) }),
        ),
      );
    }
  };

  const profileDir = os.homedir();
  const every = (ms: number, fn: () => void): (() => void) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  };
  let controller: VoiceController | null = null;
  // What the agent's file tools wrote this engine session: open_with never opens a folder they touched (review of #41).
  const agentWrites = new AgentWrites();
  // Due reminders for the phone, until the PC page takes them. `at` only goes up: the phone shows each one once.
  const notices: { text: string; at: number }[] = [];
  let noticeAt = 0;
  const agentTimers = new AgentTimers({
    now: Date.now,
    after,
    due: (timer) => {
      const text = timerDueText(timer); // the owner's own words: shown, never logged
      options.notify("Reminder", text);
      controller?.announce(text);
      noticeAt = Math.max(Date.now(), noticeAt + 1);
      notices.push({ text, at: noticeAt });
      if (notices.length > MAX_NOTICES) notices.shift();
      log.info("agent_timer_due", {});
    },
  });
  let brain: { key: string; value: OllamaBrain } | null = null;
  const voiceBrain = (): OllamaBrain | null => {
    if (!config.voiceAi) return null;
    const key = `${config.voiceAiPort}/${config.voiceAiModel}/${config.voiceAgent}`;
    if (brain?.key !== key) {
      const contextTokens = config.voiceAgent ? { contextTokens: AGENT_CONTEXT_TOKENS } : {};
      brain = { key, value: new OllamaBrain({ port: config.voiceAiPort, model: config.voiceAiModel, fetch: netFetch, timeoutMs: BRAIN_TIMEOUT_MS, log, now: Date.now, ...contextTokens }) };
    }
    return brain.value;
  };
  let agentBrain: { key: string; value: OllamaToolBrain } | null = null;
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
  let cloudKeyVersion = 0;
  let cloudBrain: { key: string; value: ClaudeToolBrain } | null = null;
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
          spent: (usd) => cloudSpend.add(usd),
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
    now: Date.now,
    log,
  });
  const voiceAgent = (): VoiceAgentDeps | null => {
    if (!config.voiceAi || !config.voiceAgent) return null;
    return {
      brain: agentBrainSwitch,
      slots: (helper, executor) =>
        appSlots({
          read: agentReadTools({ helper, apps: async () => (await index.current()).catalog.entries, screens: currentScreens, log }),
          act: agentActTools({ executor, helper, screens: currentScreens, folders: userFolders, log }),
          perm: agentPermTools({ helper, folders: userFolders, log, writes: agentWrites }),
          more: agentMoreTools({
            openUrl: (url, chromeProfile) => {
              try {
                spawnDetached(browserCommand(url, chromeExe, chromeProfile), () => log.error("control_spawn_failed", {}));
                return true;
              } catch {
                return false;
              }
            },
            // Only a mailto: link (compose_email's via mail_app): the default mail app opens it as a draft.
            openMailto: (url) => (url.startsWith("mailto:") ? shell.openExternal(url).then(() => true, () => false) : Promise.resolve(false)),
            profiles: async () => (await index.current()).catalog.profiles,
            // open_with (issue #22): its apps from the catalog, started as <exe> <path>, detached, no shell.
            apps: async () => (await index.current()).catalog.entries,
            // A folder opens only from a fixed drive (security review of #37); null when the helper can't say.
            elevated: () => helper.elevated(),
            drives: () => helper.sysinfo("disk").then((info) => (info.topic === "disk" ? info.drives : null), () => null),
            launch: async (cmd) => {
              const started = await startDetached(cmd);
              if (!started) log.error("control_spawn_failed", {});
              return started;
            },
            clipboard: {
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
            writes: agentWrites,
            shutdown: (restart) =>
              new Promise<boolean>((resolve) => {
                const child = spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "shutdown.exe"), [restart ? "/r" : "/s", "/t", "0"], { detached: true, stdio: "ignore" });
                child.once("spawn", () => (child.unref(), resolve(true)));
                child.once("error", () => resolve(false));
              }),
            openSettings: (uri) => shell.openExternal(uri).then(() => true, () => false),
            screens: currentScreens,
            now: () => new Date(),
            captureScreen: async (shown) => (await screenPicture(shown))?.toPNG() ?? null,
            cloudBrainAnswering: () => agentBrainSwitch.onCloud,
            lookAt: lookPicture,
            log,
          }),
          commands: config.voiceAgentCommands,
        }),
    };
  };
  const openForVoice = async (what: string, pick?: number): Promise<OpenResult> => {
    try {
      const resolver = new Resolver(await index.current(), judge, () => memory.remembered, log, () => words.words);
      const { resolutions } = await resolver.resolve(what);
      const decision = decideOpen(resolutions, pick);
      if (decision.kind === "none") return { status: "none" };
      if (decision.kind === "unsure") return { status: "unsure", choices: decision.choices };
      const { targets, taught } = decision;
      if (taught) memory.remember(taught.item, taught.targets.map(toWire));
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
  const openFileForVoice = async (filePath: string, folder: boolean): Promise<OpenResult> => {
    try {
      if (!openablePath(filePath, folder)) return { status: "none" };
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
  const deps: VoiceControllerDeps = {
    log,
    profileDir,
    now: Date.now,
    every,
    after,
    // No hotkey in OpenNotch; the controller only quotes it in help texts.
    hotkey: config.gazeHotkey,
    get idleMs() {
      return controlIdleMs(config);
    },
    head: false,
    screens: currentScreens,
    createOverlay: () => noPage(),
    spawnHelper: () => spawnHelperProcess(controlHelperScript(options.jevRoot), process.pid, log, profileDir, "control_helper"),
    transcribe: async (samples) => {
      try {
        return await voice.transcribe(samples);
      } catch (err) {
        await recogniseFailed(err);
        throw err;
      }
    },
    speechModel: { ready: () => modelReady(voiceDir), download: () => speech.download(), warm: () => voice.warm() },
    get brain() {
      return voiceBrain();
    },
    open: openForVoice,
    openFile: openFileForVoice,
    showHelp: () => {}, // no help window: the phone page explains itself
    barVisible: () => false,
    onChange: () => {},
    notify: (text) => options.notify("Voice control", text),
    wakeWord: null, // the PC microphone is never on, so no wake word
    get agent() {
      return voiceAgent();
    },
    agentFirst: () => agentBrainSwitch.cloudFirst(),
  };
  const voiceForBridge = (): VoiceController => (controller ??= new VoiceController(deps));
  powerMonitor.on("lock-screen", () => controller?.locked());
  const displaysChanged = (): void => controller?.displaysChanged();
  screen.on("display-added", displaysChanged);
  screen.on("display-removed", displaysChanged);
  screen.on("display-metrics-changed", displaysChanged);

  // The local AI answers every command first (the grammar's brain): start Ollama if it isn't running, as the old
  // "Jev Voice" shortcut did. Never blocks the start.
  const ai = voiceBrain();
  if (ai && platform === "win32") {
    ensureOllama({
      reachable: async () => {
        const status = await ai.status();
        return status.ok || status.reason !== "unreachable";
      },
      appExists: (file) => existsSync(file),
      spawn: (file) => spawnDetached({ file, args: [] }, () => log.error("jev_ai_spawn_failed", {})),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      onStarting: () => {},
      appFile: ollamaAppFile(),
      port: config.voiceAiPort,
    }).then(
      (outcome) => log.info("jev_ai_start", { outcome }),
      (err: unknown) => log.error("jev_ai_start_failed", { error: String(err) }),
    );
  }

  // Port 0: a free port, so the old jev-launcher (if still running) never collides; bridge.json holds the real one.
  const bridge = new Bridge({
    log,
    dir: dataDir,
    port: 0,
    voiceOn: () => controller?.on ?? false,
    speechReady: () => modelReady(voiceDir),
    speechWait: () => {
      const told = speechWaitText(speech.status());
      speech.ensure();
      return told;
    },
    speechFailed: () => speech.status().state === "failed",
    inject: (samples) => voiceForBridge().inject(samples),
    injectText: (text, expect) => voiceForBridge().injectText(text, expect),
    stopCheck: (samples) => voiceForBridge().stopCheck(samples),
    stopTap: () => voiceForBridge().stopTap(),
    takeNotices: () => notices.splice(0),
    scrub: (text) => scrubError(text, "", profileDir),
  });
  await bridge.start();
  // Not awaited: a new install takes about 660 MB, and the PC page and the phone say so meanwhile.
  speech.ensure();
  log.info("jev_engine_started", { platform, browser: browser?.name ?? null, cloudKey: cloudKey.has() });

  return {
    bridgeFile: path.join(dataDir, BRIDGE_FILE),
    hasClaudeKey: () => cloudKey.has(),
    saveClaudeKey: (pasted) => {
      const result = cloudKey.save(pasted);
      if (result === "saved") {
        cloudKeyVersion += 1;
        setAgentBrain(config, "claude", dataDir, log);
      }
      log.info("cloud_key_save", { result });
      return result;
    },
    removeClaudeKey: () => {
      const removed = cloudKey.remove();
      cloudKeyVersion += 1;
      if (removed) setAgentBrain(config, "local", dataDir, log);
      return removed;
    },
    stop: async () => {
      speech.stop();
      controller?.stop();
      voice.stop();
      await bridge.stop();
    },
  };
}
