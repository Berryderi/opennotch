/**
 * Messages between the home window (src/home/home.ts) and main, plus the plain-words status the page shows. Main
 * validates every page → main payload with the parsers here before acting on it.
 *
 * Pure and dependency-free so the page bundle may import it at runtime and tests run without Electron.
 */

export type ControlModeChoice = "voice" | "head";
export type AiStatus = "ready" | "off" | "unreachable" | "model_missing" | "not_local" | "checking";
export type SpeechStatus = "ready" | "missing" | "downloading";

/** Size of the speech model download, as the voice controller's pill also says it. */
export const SPEECH_MODEL_MB = 124;

/** Everything the page shows, pushed by main on every change. */
export interface HomeState {
  mode: ControlModeChoice;
  /** False until the user picks a mode once; the page then shows neither card selected. */
  chosen: boolean;
  on: boolean;
  /** An Electron accelerator such as "Control+Alt+G". */
  hotkey: string;
  ai: { enabled: boolean; status: AiStatus; model: string };
  speech: SpeechStatus;
  platformSupported: boolean;
}

export type HomeSection = "help";

/** main → page. */
export interface HomeMainToPage {
  "home:state": HomeState;
  /** Scroll to a part of the page (the "help" command and `--home` do this). */
  "home:section": { section: HomeSection };
}

export interface SetModePayload {
  mode: ControlModeChoice;
}
export interface SetAiPayload {
  enabled: boolean;
}
export type HomeEmptyPayload = Record<string, never>;

/** page → main. */
export interface HomePageToMain {
  "home:set-mode": SetModePayload;
  "home:set-ai": SetAiPayload;
  "home:toggle": HomeEmptyPayload;
  "home:download-speech": HomeEmptyPayload;
  "home:open-settings": HomeEmptyPayload;
}

/** `window.jevHome` in the page (src/home/preload.ts): one function per message, nothing on an arbitrary channel. */
export interface HomeBridge {
  setMode(payload: SetModePayload): void;
  setAi(payload: SetAiPayload): void;
  toggle(): void;
  downloadSpeech(): void;
  openSettings(): void;
  onState(callback: (state: HomeState) => void): void;
  onSection(callback: (section: HomeSection) => void): void;
}

const MODES: readonly string[] = ["voice", "head"];
const AI_STATUSES: readonly string[] = ["ready", "off", "unreachable", "model_missing", "not_local", "checking"];
const SPEECH_STATUSES: readonly string[] = ["ready", "missing", "downloading"];
/** A model name or accelerator is short; anything longer is malformed, not a long name. */
const MAX_TEXT_CHARS = 200;

const record = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;

/** The keys an object has, for the exact-shape checks below. */
const hasOnly = (obj: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(obj).length === keys.length && keys.every((k) => k in obj);

const shortText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= MAX_TEXT_CHARS;

/** `home:set-mode`: exactly `{ mode }` with a known mode. */
export function parseSetMode(raw: unknown): SetModePayload | null {
  const obj = record(raw);
  if (!obj || !hasOnly(obj, ["mode"])) return null;
  const mode = obj.mode;
  return typeof mode === "string" && MODES.includes(mode) ? { mode: mode as ControlModeChoice } : null;
}

/** `home:set-ai`: exactly `{ enabled }` with a boolean. */
export function parseSetAi(raw: unknown): SetAiPayload | null {
  const obj = record(raw);
  if (!obj || !hasOnly(obj, ["enabled"])) return null;
  return typeof obj.enabled === "boolean" ? { enabled: obj.enabled } : null;
}

/** `home:toggle`, `home:download-speech`, `home:open-settings`: an empty object, nothing smuggled along. */
export function parseEmpty(raw: unknown): HomeEmptyPayload | null {
  const obj = record(raw);
  return obj && Object.keys(obj).length === 0 ? {} : null;
}

/** A well-formed `HomeState`, rebuilt field by field; null when anything is off. */
export function parseHomeState(raw: unknown): HomeState | null {
  const obj = record(raw);
  if (!obj) return null;
  const ai = record(obj.ai);
  if (!ai) return null;
  if (typeof obj.mode !== "string" || !MODES.includes(obj.mode)) return null;
  if (typeof obj.chosen !== "boolean" || typeof obj.on !== "boolean" || typeof obj.platformSupported !== "boolean") return null;
  if (!shortText(obj.hotkey)) return null;
  if (typeof ai.enabled !== "boolean" || typeof ai.status !== "string" || !AI_STATUSES.includes(ai.status)) return null;
  // The model name may be empty only if the AI is off; it is shown to the user, never logged.
  if (typeof ai.model !== "string" || ai.model.length > MAX_TEXT_CHARS) return null;
  if (typeof obj.speech !== "string" || !SPEECH_STATUSES.includes(obj.speech)) return null;
  return {
    mode: obj.mode as ControlModeChoice,
    chosen: obj.chosen,
    on: obj.on,
    hotkey: obj.hotkey,
    ai: { enabled: ai.enabled, status: ai.status as AiStatus, model: ai.model },
    speech: obj.speech as SpeechStatus,
    platformSupported: obj.platformSupported,
  };
}

/** The page → main parser for each channel; the window runs these before any listener hears a payload. */
export const HOME_PAGE_PARSERS = {
  "home:set-mode": parseSetMode,
  "home:set-ai": parseSetAi,
  "home:toggle": parseEmpty,
  "home:download-speech": parseEmpty,
  "home:open-settings": parseEmpty,
} as const satisfies { [K in keyof HomePageToMain]: (raw: unknown) => HomePageToMain[K] | null };

/** "Control+Alt+G" → "Ctrl+Alt+G": the name people see on their keyboard. */
export function formatHotkey(accelerator: string): string {
  return accelerator
    .split("+")
    .map((part) => (part === "Control" || part === "CommandOrControl" || part === "CmdOrCtrl" ? "Ctrl" : part))
    .join("+");
}

export type RowTone = "ok" | "warn" | "busy" | "off";
export type RowAction = "download-speech" | "open-settings";
export interface StatusRow {
  id: "speech" | "ai";
  label: string;
  tone: RowTone;
  /** One plain sentence: what is going on and, when it is not ready, what to do. */
  text: string;
  action: { id: RowAction; label: string } | null;
}

/** Status rows in plain words. A row that is not ready never blocks the basic commands, and says so. */
export function statusRows(state: HomeState): StatusRow[] {
  return [speechRow(state), aiRow(state)];
}

function speechRow({ speech }: HomeState): StatusRow {
  const label = "Speech model";
  switch (speech) {
    case "ready":
      return { id: "speech", label, tone: "ok", text: "Ready. It listens on this PC.", action: null };
    case "downloading":
      return { id: "speech", label, tone: "busy", text: "Downloading… this takes a minute and only happens once.", action: null };
    case "missing":
      return {
        id: "speech",
        label,
        tone: "warn",
        text: `Not downloaded yet (${SPEECH_MODEL_MB} MB, once). Voice control needs it.`,
        action: { id: "download-speech", label: "Download" },
      };
  }
}

function aiRow({ ai }: HomeState): StatusRow {
  const label = "AI helper";
  const settings = { id: "open-settings", label: "Open settings" } as const;
  if (!ai.enabled || ai.status === "off") {
    return { id: "ai", label, tone: "off", text: "Off. Basic commands still work; other requests are not understood.", action: null };
  }
  switch (ai.status) {
    case "ready":
      return { id: "ai", label, tone: "ok", text: `Ready (${ai.model}). It runs on this PC.`, action: null };
    case "checking":
      return { id: "ai", label, tone: "busy", text: "Checking…", action: null };
    case "unreachable":
      return {
        id: "ai",
        label,
        tone: "warn",
        text: "Ollama isn't running: basic commands still work. Start Ollama to let the AI handle other requests.",
        action: null,
      };
    case "model_missing":
      return {
        id: "ai",
        label,
        tone: "warn",
        text: `Ollama is running but "${ai.model}" isn't installed: basic commands still work. In a terminal, run: ollama pull ${ai.model}`,
        action: settings,
      };
    case "not_local":
      return {
        id: "ai",
        label,
        tone: "warn",
        text: `"${ai.model}" is a cloud model, so it is not used: basic commands still work. Choose a model that runs on this PC in the settings file (voiceAiModel).`,
        action: settings,
      };
  }
}
