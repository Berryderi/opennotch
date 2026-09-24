import { describe, expect, it } from "vitest";
import { Endpointer } from "../src/renderer/endpointer";

const RATE = 16_000;
/** The audio thread hands over blocks of this many samples. */
const BLOCK = 128;
const PAUSE_MS = 1000;
const MAX_PHRASE_MS = 30_000;
const SPEECH_AMPLITUDE = 0.2;
const ROOM_AMPLITUDE = 0.001;
const FAN_AMPLITUDE = 0.03;
const MS_PER_SECOND = 1000;

/** Deterministic noise, so a failure can be replayed. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const samplesFor = (ms: number) => Math.round((ms / MS_PER_SECOND) * RATE);

function noise(ms: number, amplitude: number, seed = 1): Float32Array {
  const next = random(seed);
  return Float32Array.from({ length: samplesFor(ms) }, () => (next() * 2 - 1) * amplitude);
}

/** A voice-like tone that rises and falls in loudness four times a second, over quiet room noise. */
function speech(ms: number, amplitude = SPEECH_AMPLITUDE): Float32Array {
  const room = noise(ms, ROOM_AMPLITUDE, 7);
  return room.map((n, i) => {
    const t = i / RATE;
    const syllables = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t);
    return n + amplitude * syllables * Math.sin(2 * Math.PI * 180 * t);
  });
}

const join = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
};

/** Feeds audio in the audio thread's block size; returns each phrase with the time it was handed over. */
function run(endpointer: Endpointer, audio: Float32Array): { atMs: number; ms: number }[] {
  const phrases: { atMs: number; ms: number }[] = [];
  for (let i = 0; i < audio.length; i += BLOCK) {
    const phrase = endpointer.push(audio.subarray(i, i + BLOCK));
    if (phrase) phrases.push({ atMs: ((i + BLOCK) / RATE) * MS_PER_SECOND, ms: (phrase.length / RATE) * MS_PER_SECOND });
  }
  return phrases;
}

const endpointer = () => new Endpointer({ sampleRate: RATE, pauseMs: PAUSE_MS, maxPhraseMs: MAX_PHRASE_MS });

describe("Endpointer", () => {
  it("hands over a phrase once the speaker has been quiet for the pause", () => {
    const phrases = run(endpointer(), join(noise(500, ROOM_AMPLITUDE), speech(2000), noise(1500, ROOM_AMPLITUDE)));
    expect(phrases).toHaveLength(1);
    // Speech ends at 2.5 s, so the phrase is handed over one pause later.
    expect(phrases[0]!.atMs).toBeGreaterThanOrEqual(2500 + PAUSE_MS - 50);
    expect(phrases[0]!.atMs).toBeLessThanOrEqual(2500 + PAUSE_MS + 100);
    // All of the speech, plus a little quiet either side so soft first and last sounds are kept.
    expect(phrases[0]!.ms).toBeGreaterThanOrEqual(2000);
    expect(phrases[0]!.ms).toBeLessThan(2000 + 800);
  });

  it("keeps a phrase whole across a short breath", () => {
    const audio = join(speech(1200), noise(400, ROOM_AMPLITUDE), speech(1200), noise(1500, ROOM_AMPLITUDE));
    expect(run(endpointer(), audio)).toHaveLength(1);
  });

  it("hands over each phrase when the speaker pauses between them", () => {
    const quiet = noise(1500, ROOM_AMPLITUDE);
    expect(run(endpointer(), join(speech(1000), quiet, speech(1000), quiet))).toHaveLength(2);
  });

  it("catches speech that starts the moment the microphone opens", () => {
    expect(run(endpointer(), join(speech(1500), noise(1500, ROOM_AMPLITUDE)))).toHaveLength(1);
  });

  it("ignores a click or a knock", () => {
    const audio = join(noise(500, ROOM_AMPLITUDE), speech(60, 0.5), noise(2000, ROOM_AMPLITUDE));
    expect(run(endpointer(), audio)).toHaveLength(0);
  });

  it("learns a steady fan within a few seconds, and still hears speech over it", () => {
    const fan = (ms: number, seed: number) => noise(ms, FAN_AMPLITUDE, seed);
    const underSpeech = fan(1500, 4);
    const phrases = run(endpointer(), join(fan(8000, 3), speech(1500).map((s, i) => s + underSpeech[i]!), fan(2000, 5)));
    const afterLearning = phrases.filter((p) => p.atMs > 5000);
    expect(afterLearning).toHaveLength(1);
    expect(afterLearning[0]!.atMs).toBeGreaterThan(9500);
  });

  it("cuts a phrase that runs past the longest allowed", () => {
    const short = new Endpointer({ sampleRate: RATE, pauseMs: PAUSE_MS, maxPhraseMs: 3000 });
    const phrases = run(short, speech(4000));
    expect(phrases).toHaveLength(1);
    expect(phrases[0]!.ms).toBeLessThanOrEqual(3000 + 20);
  });

  it("hands over the phrase in progress when listening stops", () => {
    const e = endpointer();
    run(e, join(noise(300, ROOM_AMPLITUDE), speech(900)));
    expect(e.flush()?.length).toBeGreaterThanOrEqual(samplesFor(900));
    expect(e.flush()).toBeNull();
  });

  it("has nothing to hand over when only the room was heard", () => {
    const e = endpointer();
    run(e, noise(2000, ROOM_AMPLITUDE));
    expect(e.flush()).toBeNull();
  });
});
