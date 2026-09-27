import type { Logger } from "./log";
import { MATCH_MODEL } from "./matchModel";
import { VOICE_MODEL, type VoiceModel } from "./voiceModel";

/** Schemes the bar's own page may load: its files, and DevTools. None of them leaves the device. */
const LOCAL_SCHEMES = new Set(["file:", "devtools:", "blob:", "data:"]);
const PINNED_MODELS: VoiceModel[] = [VOICE_MODEL, MATCH_MODEL];

export function localPageUrl(url: string): boolean {
  try {
    return LOCAL_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** The only downloads the app makes: a pinned file of a pinned model, at its pinned commit. */
export function pinnedModelUrl(url: string): boolean {
  return PINNED_MODELS.some((m) => m.files.some((f) => url === `https://huggingface.co/${m.repo}/resolve/${m.revision}/${f.name}`));
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "(unparseable)";
  }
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
