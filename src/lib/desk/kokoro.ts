// Server side only: Kokoro through sherpa-onnx-node, on this computer's CPU. Nothing is sent anywhere. The model is a
// one-time download (npm run voice:get, docs/DESK.md "PC + jev-launcher"); without it, speechFor() resolves null and the phone uses its
// own voice. Loaded on first use, then kept for the life of the server.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { OfflineTts as Tts } from "sherpa-onnx-node";
import { encodeWavPcm16 } from "./wav";
import { VOICE_SPEAKER_ID, voiceCache, voiceDirCandidates, voiceDisabled } from "./voice";

/**
 * CPU threads for one reply. Measured on Andrei's PC (16 cores), full-precision model: 4 threads made a 2.4 s answer in
 * 1.2 s, 2 threads in 1.6 s; the int8 model was slower at every count, and slower again at 8 threads.
 */
const VOICE_THREADS = 4;
/** No reply is longer than this once spoken (voiceText caps the text). */
const MAX_VOICE_SECONDS = 60;

/** The first candidate folder that holds a Kokoro model, with its file names. (turbopackIgnore: the model lives outside the
 *  project, so the build must not trace these paths into the server output.) */
function findModel(): { dir: string; model: string } | null {
  for (const dir of voiceDirCandidates(process.env, process.platform, homedir())) {
    for (const model of ["model.onnx", "model.int8.onnx"]) {
      if (existsSync(join(/*turbopackIgnore: true*/ dir, model)) && existsSync(join(/*turbopackIgnore: true*/ dir, "voices.bin"))) return { dir, model };
    }
  }
  return null;
}

let tts: Promise<Tts | null> | null = null;

/** The loaded voice, or null when it is off, not downloaded or failed to load (said once in the server log). */
function loadTts(): Promise<Tts | null> {
  tts ??= (async () => {
    if (voiceDisabled(process.env)) return null;
    const found = findModel();
    if (!found) {
      console.warn(JSON.stringify({ event: "desk.voice_missing", hint: "run npm run voice:get, or set POCKETNOTCH_VOICE_DIR" }));
      return null;
    }
    try {
      const started = Date.now();
      const { OfflineTts } = await import("sherpa-onnx-node");
      const { dir, model } = found;
      const loaded = await OfflineTts.createAsync({
        model: {
          kokoro: {
            model: join(/*turbopackIgnore: true*/ dir, model),
            voices: join(/*turbopackIgnore: true*/ dir, "voices.bin"),
            tokens: join(/*turbopackIgnore: true*/ dir, "tokens.txt"),
            dataDir: join(/*turbopackIgnore: true*/ dir, "espeak-ng-data"),
            lexicon: join(/*turbopackIgnore: true*/ dir, "lexicon-us-en.txt"),
            lang: "en-us",
          },
          numThreads: VOICE_THREADS,
          provider: "cpu",
          debug: false,
        },
        maxNumSentences: 1,
      });
      console.info(JSON.stringify({ event: "desk.voice_ready", model, ms: Date.now() - started }));
      return loaded;
    } catch (error) {
      console.warn(JSON.stringify({ event: "desk.voice_load_failed", error: error instanceof Error ? error.message : String(error) }));
      return null;
    }
  })();
  return tts;
}

/** A WAV of `text` in the friendly voice, or null (no voice here: the phone falls back to its own). Shared per text. */
export const speechFor = voiceCache(async (text: string): Promise<Uint8Array | null> => {
  const voice = await loadTts();
  if (!voice || !text) return null;
  const started = Date.now();
  const audio = await voice.generateAsync({ text, sid: VOICE_SPEAKER_ID, speed: 1 });
  console.info(JSON.stringify({ event: "desk.voice_made", chars: text.length, ms: Date.now() - started, seconds: +(audio.samples.length / audio.sampleRate).toFixed(2) }));
  return encodeWavPcm16(audio.samples, audio.sampleRate, MAX_VOICE_SECONDS);
});
