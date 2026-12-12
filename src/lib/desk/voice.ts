// The phone's spoken replies in a human voice (Andrei, 2026-11-29: "it sounds so robotic... have it sound like a human
// and friendly"). Kokoro, an open-source voice model, runs on this computer (src/lib/desk/kokoro.ts); this file holds
// the parts that don't need it, so node --test runs them (no imports from node:*, erasable TypeScript).

/** The model folders tried, best first: full precision is faster on a CPU than int8, and sounds a little cleaner. */
export const VOICE_MODEL_NAMES = ["kokoro-multi-lang-v1_0", "kokoro-int8-multi-lang-v1_0"] as const;

/** af_heart: Kokoro's warm, friendly American English voice (speaker 3 in the v1.0 model's speaker_names). */
export const VOICE_SPEAKER_ID = 3;

/** The part of the sherpa-onnx voice that speaks: this is all speechFor() asks of it (a fake stands in for it in tests). */
export interface SpeechVoice {
  generateAsync(request: { text: string; sid: number; speed: number; enableExternalBuffer: boolean }): Promise<{ samples: Float32Array; sampleRate: number }>;
}

/**
 * Speaks `text`. enableExternalBuffer is false because the app runs the server inside Electron (ELECTRON_RUN_AS_NODE), whose
 * V8 forbids the native "external" buffers the addon returns by default: generateAsync then fails with "TTS settlement
 * failed" and the phone never got the friendly voice (found 2026-12-11; plain Node accepts both).
 */
export function speak(voice: SpeechVoice, text: string) {
  return voice.generateAsync({ text, sid: VOICE_SPEAKER_ID, speed: 1, enableExternalBuffer: false });
}

/** How many spoken replies are kept: "Working on it…" plus the last few answers. */
export const VOICE_CACHE_SIZE = 16;

/** The longest text spoken (the reply route caps text at 4 KB; a long answer is read up to here, the caption has it all). */
export const MAX_VOICE_CHARS = 600;

type Env = Record<string, string | undefined>;

/** "off" turns the voice off (the phone then uses its own). */
export function voiceDisabled(env: Env): boolean {
  return env.OPENNOTCH_VOICE?.trim().toLowerCase() === "off";
}

/**
 * The folders the model may be in, in the order they are tried: OPENNOTCH_VOICE_DIR alone when set, else each model
 * name under %LOCALAPPDATA%\opennotch\tts (Windows) or ~/.local/share/opennotch/tts, then the same under the old
 * name (pocketnotch, until 2026-11-30), so a model downloaded before the rename is still found.
 */
export function voiceDirCandidates(env: Env, platform: string, home: string): string[] {
  const set = env.OPENNOTCH_VOICE_DIR?.trim();
  if (set) return [set];
  const sep = platform === "win32" ? "\\" : "/";
  const root = platform === "win32" ? env.LOCALAPPDATA || [home, "AppData", "Local"].join(sep) : env.XDG_DATA_HOME || [home, ".local", "share"].join(sep);
  return ["opennotch", "pocketnotch"].flatMap((app) => VOICE_MODEL_NAMES.map((name) => [root, app, "tts", name].join(sep)));
}

/** The text as it is read aloud: trimmed, spaces collapsed, cut at a word near MAX_VOICE_CHARS. */
export function voiceText(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= MAX_VOICE_CHARS) return t;
  const cut = t.slice(0, MAX_VOICE_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${space > MAX_VOICE_CHARS / 2 ? cut.slice(0, space) : cut}…`;
}

/**
 * One synthesis per text, shared by everyone who asks (the reply route starts it, the phone's request waits for it).
 * A failed one is forgotten, so the next request tries again. At most `max` texts are kept, oldest out first.
 */
export function voiceCache<T>(synth: (text: string) => Promise<T>, max = VOICE_CACHE_SIZE): (text: string) => Promise<T> {
  const kept = new Map<string, Promise<T>>();
  return (raw: string) => {
    const text = voiceText(raw);
    const hit = kept.get(text);
    if (hit) {
      kept.delete(text); // most recently used goes to the end
      kept.set(text, hit);
      return hit;
    }
    const made = synth(text);
    kept.set(text, made);
    made.catch(() => {
      if (kept.get(text) === made) kept.delete(text);
    });
    while (kept.size > max) kept.delete(kept.keys().next().value as string);
    return made;
  };
}
