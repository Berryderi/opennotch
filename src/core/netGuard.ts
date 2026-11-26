import { ollamaUrlAllowed } from "./control/brain";
import { FACE_MODEL, KWS_MODEL } from "./gaze/models";
import type { Logger } from "./log";
import { MATCH_MODEL } from "./matchModel";
import { fileUrl, VOICE_MODEL, type VoiceModel } from "./voiceModel";

/** Schemes the bar's own page may load: its files, and DevTools. None of them leaves the device. */
const LOCAL_SCHEMES = new Set(["file:", "devtools:", "blob:", "data:"]);
const PINNED_MODELS: VoiceModel[] = [VOICE_MODEL, MATCH_MODEL, FACE_MODEL, KWS_MODEL];

export function localPageUrl(url: string): boolean {
  try {
    return LOCAL_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** Whether `url` is the exact pinned URL of some file in `models`. Fails closed: a model entry that
 * can't say what its own file's URL is (`fileUrl` throws) simply doesn't match, rather than
 * propagating — this is the sole `allowed` predicate behind `guardedFetch`, and one malformed pin
 * must never turn every network call into a thrown exception instead of a logged refusal. */
export function urlIsPinned(url: string, models: VoiceModel[]): boolean {
  return models.some((m) =>
    m.files.some((f) => {
      try {
        return url === fileUrl(m, f);
      } catch {
        return false;
      }
    }),
  );
}

/** The only downloads the app makes: a pinned file of a pinned model, at its pinned commit or URL. String equality only. */
export function pinnedModelUrl(url: string): boolean {
  return urlIsPinned(url, PINNED_MODELS);
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "(unparseable)";
  }
}

/** The cloud brain's only address (the Messages API), when Andrei has turned it on with his own key. */
export const CLAUDE_MESSAGES_URL = "https://api.anthropic.com/v1/messages";

/** Exactly the Messages endpoint, by string equality, like the Ollama check: no parsing to be talked around. */
export function claudeUrlAllowed(url: string): boolean {
  return url === CLAUDE_MESSAGES_URL;
}

/**
 * What main may fetch: a pinned model file; the local AI's loopback address while voiceAi is on; and the cloud
 * brain's address only while the cloud brain is on (the setting chosen and a key saved).
 */
export function mainUrlAllowed(url: string, s: { voiceAi: boolean; voiceAiPort: number; cloudBrain: boolean }): boolean {
  return pinnedModelUrl(url) || (s.voiceAi && ollamaUrlAllowed(url, s.voiceAiPort)) || (s.cloudBrain && claudeUrlAllowed(url));
}

/** A `fetch` that refuses any URL `allowed` rejects; each refusal is logged by host, never by full URL. */
export function guardedFetch(allowed: (url: string) => boolean, log: Logger, fetchFn: typeof fetch = fetch): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!allowed(url)) {
      log.warn("network_blocked", { host: hostOf(url), from: "main" });
      return Promise.reject(new Error(`network request blocked: ${hostOf(url)}`));
    }
    return fetchFn(input, init);
  }) as typeof fetch;
}
