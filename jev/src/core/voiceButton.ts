import path from "node:path";

/** Passed by the "Jev Voice" shortcut (scripts/make-voice-shortcut.ps1): turn voice control on, never off. */
export const VOICE_FLAG = "--voice";

/** The port the Ollama app listens on; a custom port means a server the user runs some other way, left alone. */
const OLLAMA_DEFAULT_PORT = 11434;
/** The Ollama app starts its server in a few seconds; checked this often, this many times (20 s in all) before giving up. */
const OLLAMA_START_POLL_MS = 1000;
const OLLAMA_START_POLLS = 20;

export type OllamaStart = "up" | "started" | "still_down" | "no_app" | "not_default_port";

export interface OllamaStartDeps {
  /** Whether the Ollama server answers (any reply, even "model missing", means it runs). */
  reachable: () => Promise<boolean>;
  appExists: (file: string) => boolean;
  spawn: (file: string) => void;
  sleep: (ms: number) => Promise<void>;
  /** Called once, just before the app is started, so the user hears why voice control is not on yet. */
  onStarting: () => void;
  appFile: string | null;
  port: number;
}

/**
 * Voice control checks the local AI once, when it turns on, and runs the whole session without it if Ollama does not
 * answer. So the shortcut starts Ollama first: the installed app at its fixed path only, never anything found on PATH.
 */
export async function ensureOllama(deps: OllamaStartDeps): Promise<OllamaStart> {
  if (await deps.reachable()) return "up";
  if (deps.port !== OLLAMA_DEFAULT_PORT) return "not_default_port";
  if (!deps.appFile || !deps.appExists(deps.appFile)) return "no_app";
  deps.onStarting();
  deps.spawn(deps.appFile);
  for (let i = 0; i < OLLAMA_START_POLLS; i++) {
    await deps.sleep(OLLAMA_START_POLL_MS);
    if (await deps.reachable()) return "started";
  }
  return "still_down";
}

/** Where the Ollama installer puts its app for this user; null without a LOCALAPPDATA folder. */
export function ollamaAppFile(env: NodeJS.ProcessEnv = process.env): string | null {
  const base = env.LOCALAPPDATA;
  return base ? path.win32.join(base, "Programs", "Ollama", "ollama app.exe") : null;
}
