// Does the friendly voice work on this PC, outside the app? Loads the same Kokoro model with the same settings as
// src/lib/desk/kokoro.ts and makes one short spoken line each way the code might call sherpa-onnx-node.
//   node scripts/voice-check.mjs [folder-of-the-model] [out.wav]
// Loads a model (a few seconds of CPU): not while someone is working at the PC.
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sherpa = require("sherpa-onnx-node");
const TEXT = "Working on it. I opened the calculator.";
const SPEAKER = 3; // VOICE_SPEAKER_ID in src/lib/desk/voice.ts (af_heart)
const dir = process.argv[2] ?? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "opennotch", "tts", "kokoro-multi-lang-v1_0");
const out = process.argv[3];

const wav = (samples, rate) => {
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => pcm.writeInt16LE(Math.max(-1, Math.min(1, s)) * 32767, i * 2));
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + pcm.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
};

const started = Date.now();
const tts = await sherpa.OfflineTts.createAsync({
  model: {
    kokoro: {
      model: join(dir, "model.onnx"),
      voices: join(dir, "voices.bin"),
      tokens: join(dir, "tokens.txt"),
      dataDir: join(dir, "espeak-ng-data"),
      lexicon: join(dir, "lexicon-us-en.txt"),
      lang: "en-us",
    },
    numThreads: 4,
    provider: "cpu",
    debug: false,
  },
  maxNumSentences: 1,
});
console.log(JSON.stringify({ loaded: true, ms: Date.now() - started, sherpa: require("sherpa-onnx-node/package.json").version, sampleRate: tts.sampleRate }));

const request = { text: TEXT, sid: SPEAKER, speed: 1 };
// Electron's V8 refuses the native "external" buffers the addon returns by default (the cause of "TTS settlement failed"
// in the app, which runs the server under ELECTRON_RUN_AS_NODE). The fixed call turns them off.
const variants = {
  "generateAsync with default buffers": () => tts.generateAsync({ ...request }),
  "generateAsync enableExternalBuffer:false (as src/lib/desk/kokoro.ts calls it)": () => tts.generateAsync({ ...request, enableExternalBuffer: false }),
  "generateAsync with an onProgress handler": () => tts.generateAsync({ ...request, onProgress: () => 1 }),
  "generate (synchronous), enableExternalBuffer:false": async () => tts.generate({ ...request, enableExternalBuffer: false }),
  "two generateAsync at once": async () => {
    const [a] = await Promise.all([tts.generateAsync({ ...request, enableExternalBuffer: false }), tts.generateAsync({ ...request, enableExternalBuffer: false, text: "Done." })]);
    return a;
  },
};
let saved = false;
for (const [name, run] of Object.entries(variants)) {
  const t = Date.now();
  try {
    const audio = await run();
    const seconds = +(audio.samples.length / audio.sampleRate).toFixed(2);
    console.log(JSON.stringify({ variant: name, ok: audio.samples.length > 0, ms: Date.now() - t, seconds, wavBytes: 44 + audio.samples.length * 2 }));
    if (out && !saved && audio.samples.length) {
      writeFileSync(out, wav(audio.samples, audio.sampleRate));
      saved = true;
    }
  } catch (error) {
    console.log(JSON.stringify({ variant: name, ok: false, ms: Date.now() - t, error: error instanceof Error ? error.message : String(error) }));
  }
}
process.exit(0);
