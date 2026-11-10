import { describe, expect, it } from "vitest";
import { UtteranceListener, type Utterance } from "../src/core/control/listener";
import { SAMPLE_RATE } from "../src/core/voice";
import type { Logger } from "../src/core/log";

const MS_PER_SECOND = 1000;
/** The voice page hands over about this much audio at a time. */
const BATCH_MS = 100;
const SPEECH_AMPLITUDE = 0.2;
const ROOM_AMPLITUDE = 0.001;
/** Speech onset must be reported this close to the truth. */
const ONSET_TOLERANCE_MS = 150;
const CLOCK_ORIGIN_MS = 1_000_000;
/** Quiet the listener leaves either side of the speech it hands to the recogniser. */
const ASR_PAD_MS = 150;
/** Quiet the endpointer keeps either side (its pre-roll and tail): what a retry is sent. */
const ENDPOINTER_PAD_MS = 300;
/** The endpointer works in 20 ms windows, so a trimmed length can be a few windows out. */
const TRIM_TOLERANCE_MS = 60;

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const samplesFor = (ms: number) => Math.round((ms / MS_PER_SECOND) * SAMPLE_RATE);

function silence(ms: number, seed = 1): Float32Array {
  const next = random(seed);
  return Float32Array.from({ length: samplesFor(ms) }, () => (next() * 2 - 1) * ROOM_AMPLITUDE);
}

/** A voice-like tone over quiet room noise, loud from its first sample. */
function burst(ms: number, seed = 7): Float32Array {
  return silence(ms, seed).map((n, i) => {
    const t = i / SAMPLE_RATE;
    return n + SPEECH_AMPLITUDE * (0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t)) * Math.sin(2 * Math.PI * 180 * t);
  });
}

function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function fakeLog(): Logger & { events: { level: string; event: string; data?: Record<string, unknown> }[] } {
  const events: { level: string; event: string; data?: Record<string, unknown> }[] = [];
  return {
    events,
    info: (event, data) => void events.push({ level: "info", event, data }),
    warn: (event, data) => void events.push({ level: "warn", event, data }),
    error: (event, data) => void events.push({ level: "error", event, data }),
  };
}

/** Lets pending promise callbacks run. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

interface Rig {
  utterances: Utterance[];
  speaking: boolean[];
  transcribed: Float32Array[];
  log: ReturnType<typeof fakeLog>;
  listener: UtteranceListener;
  /** Feeds audio in batches, moving the clock as the audio thread would. */
  play(audio: Float32Array, batchSamples?: number): Promise<void>;
}

function rig(transcribe: (samples: Float32Array) => Promise<string>, options?: { pauseMs?: number; maxPhraseMs?: number }): Rig {
  const utterances: Utterance[] = [];
  const speaking: boolean[] = [];
  const transcribed: Float32Array[] = [];
  const log = fakeLog();
  let fed = 0;
  const listener = new UtteranceListener(
    {
      transcribe: (samples) => {
        transcribed.push(samples);
        return transcribe(samples);
      },
      now: () => CLOCK_ORIGIN_MS + (fed / SAMPLE_RATE) * MS_PER_SECOND,
      onUtterance: (u) => void utterances.push(u),
      onSpeaking: (s) => void speaking.push(s),
      log,
    },
    options,
  );
  return {
    utterances,
    speaking,
    transcribed,
    log,
    listener,
    async play(audio, batchSamples = samplesFor(BATCH_MS)) {
      for (let i = 0; i < audio.length; i += batchSamples) {
        const batch = audio.subarray(i, Math.min(audio.length, i + batchSamples));
        fed += batch.length;
        listener.feed(batch);
        await settle();
      }
    },
  };
}

describe("UtteranceListener", () => {
  it("delivers one utterance with its onset within 150 ms (silence, tone burst, silence)", async () => {
    const r = rig(async () => "open chrome");
    await r.play(join(silence(1000), burst(800), silence(1500, 3)));
    expect(r.utterances).toHaveLength(1);
    const u = r.utterances[0]!;
    expect(u.text).toBe("open chrome");
    const onset = CLOCK_ORIGIN_MS + 1000;
    expect(Math.abs(u.startedAt - onset)).toBeLessThanOrEqual(ONSET_TOLERANCE_MS);
    // The speech ended 1800 ms into the stream; the utterance end is derived the same way.
    expect(Math.abs(u.endedAt - (CLOCK_ORIGIN_MS + 1800))).toBeLessThanOrEqual(ONSET_TOLERANCE_MS);
    expect(u.endedAt).toBeGreaterThan(u.startedAt);
  });

  it("keeps the onset accurate when batches do not line up with the 20 ms windows", async () => {
    const r = rig(async () => "scroll down");
    await r.play(join(silence(1300), burst(500), silence(1500, 3)), 1013);
    expect(r.utterances).toHaveLength(1);
    expect(Math.abs(r.utterances[0]!.startedAt - (CLOCK_ORIGIN_MS + 1300))).toBeLessThanOrEqual(ONSET_TOLERANCE_MS);
  });

  it("delivers several utterances in speaking order even when a later one is recognised sooner", async () => {
    const resolvers: ((text: string) => void)[] = [];
    const r = rig(() => new Promise<string>((resolve) => resolvers.push(resolve)));
    await r.play(join(silence(600), burst(500), silence(1000, 3), burst(500, 9), silence(1000, 4)));
    expect(resolvers).toHaveLength(2);
    resolvers[1]!("second");
    await settle();
    expect(r.utterances).toHaveLength(0);
    resolvers[0]!("first");
    await settle();
    expect(r.utterances.map((u) => u.text)).toEqual(["first", "second"]);
    expect(r.utterances[0]!.startedAt).toBeLessThan(r.utterances[1]!.startedAt);
  });

  it("drops a phrase the recogniser hears nothing in, after one more try", async () => {
    const r = rig(async () => "   ");
    await r.play(join(silence(600), burst(500), silence(1200, 3)));
    expect(r.transcribed).toHaveLength(2);
    expect(r.utterances).toHaveLength(0);
  });

  it("hands the recogniser the speech with 150 ms of quiet either side (it hears nothing in a short phrase padded with more)", async () => {
    const r = rig(async () => "stop");
    await r.play(join(silence(1000), burst(800), silence(1500, 3)));
    expect(r.transcribed).toHaveLength(1);
    const heard = r.transcribed[0]!;
    expect(Math.abs(heard.length - samplesFor(800 + 2 * ASR_PAD_MS))).toBeLessThanOrEqual(samplesFor(TRIM_TOLERANCE_MS));
    // Its own buffer: the speech worker is sent the samples, and a view would drag the whole phrase along.
    expect(heard.byteOffset).toBe(0);
    expect(heard.buffer.byteLength).toBe(heard.length * Float32Array.BYTES_PER_ELEMENT);
    // The speech itself is all there: the loud part starts ~150 ms in and ends ~150 ms before the end.
    const loud = (i: number): boolean => Math.abs(heard[i]!) > SPEECH_AMPLITUDE / 4;
    const firstLoud = heard.findIndex((_, i) => loud(i));
    const lastLoud = heard.findLastIndex((_, i) => loud(i));
    expect(Math.abs(firstLoud - samplesFor(ASR_PAD_MS))).toBeLessThanOrEqual(samplesFor(TRIM_TOLERANCE_MS));
    expect(Math.abs(heard.length - lastLoud - samplesFor(ASR_PAD_MS))).toBeLessThanOrEqual(samplesFor(TRIM_TOLERANCE_MS));
  });

  it("tries once more with the wider padding when nothing was heard, and delivers what that hears", async () => {
    let calls = 0;
    const r = rig(async () => (++calls === 1 ? "" : "undo"));
    await r.play(join(silence(1000), burst(400), silence(1500, 3)));
    expect(r.transcribed).toHaveLength(2);
    expect(r.transcribed[1]!.length).toBeGreaterThan(r.transcribed[0]!.length);
    expect(Math.abs(r.transcribed[1]!.length - samplesFor(400 + 2 * ENDPOINTER_PAD_MS))).toBeLessThanOrEqual(samplesFor(TRIM_TOLERANCE_MS));
    expect(r.utterances.map((u) => u.text)).toEqual(["undo"]);
    expect(r.log.events.filter((e) => e.event === "control_heard")[0]?.data?.retried).toBe(true);
  });

  it("keeps all of a phrase that begins right at the start of the stream", async () => {
    const r = rig(async () => "go back");
    await r.play(join(burst(500), silence(1200, 3)));
    expect(r.transcribed).toHaveLength(1);
    expect(Math.abs(r.transcribed[0]![0]!)).toBeGreaterThan(0);
    expect(r.transcribed[0]!.length).toBeGreaterThanOrEqual(samplesFor(500));
  });

  it("logs a failed transcription without any text and keeps listening", async () => {
    let calls = 0;
    const r = rig(async () => {
      calls++;
      if (calls === 1) throw new Error("secret words the user said");
      return "go back";
    });
    await r.play(join(silence(600), burst(500), silence(1000, 3), burst(500, 9), silence(1000, 4)));
    expect(r.utterances.map((u) => u.text)).toEqual(["go back"]);
    const failed = r.log.events.filter((e) => e.event === "control_asr_failed");
    expect(failed).toHaveLength(1);
    expect(JSON.stringify(failed)).not.toContain("secret");
  });

  it("logs control_heard with lengths only", async () => {
    const r = rig(async () => "private words");
    await r.play(join(silence(600), burst(500), silence(1200, 3)));
    const heard = r.log.events.filter((e) => e.event === "control_heard");
    expect(heard).toHaveLength(1);
    expect(Object.keys(heard[0]!.data ?? {}).sort()).toEqual(["audioMs", "chars", "recogniseMs", "retried"]);
    expect(heard[0]!.data?.chars).toBe("private words".length);
    expect(JSON.stringify(r.log.events)).not.toContain("private");
  });

  it("cuts a phrase that never pauses at maxPhraseMs and measures the onset of the cut piece", async () => {
    const r = rig(async () => "text", { pauseMs: 600, maxPhraseMs: 3000 });
    await r.play(join(silence(600), burst(4000), silence(1200, 3)));
    expect(r.utterances.length).toBeGreaterThanOrEqual(2);
    expect(Math.abs(r.utterances[0]!.startedAt - (CLOCK_ORIGIN_MS + 600))).toBeLessThanOrEqual(ONSET_TOLERANCE_MS);
  });

  it("stop() drops recognition still in flight and ignores later audio", async () => {
    let resolve!: (text: string) => void;
    const r = rig(() => new Promise<string>((res) => (resolve = res)));
    await r.play(join(silence(600), burst(500), silence(1200, 3)));
    r.listener.stop();
    resolve("too late");
    await settle();
    expect(r.utterances).toHaveLength(0);
    await r.play(join(silence(600), burst(500, 9), silence(1200, 4)));
    expect(r.transcribed).toHaveLength(1);
    expect(r.utterances).toHaveLength(0);
  });

  it("does not hand over a phrase that stop() interrupted mid-speech", async () => {
    const r = rig(async () => "x");
    await r.play(join(silence(600), burst(500)));
    r.listener.stop();
    await settle();
    expect(r.transcribed).toHaveLength(0);
  });

  it("ignores a knock that is too short to be a word", async () => {
    const r = rig(async () => "x");
    await r.play(join(silence(600), burst(60), silence(1200, 3)));
    expect(r.transcribed).toHaveLength(0);
  });

  it("reports speaking while speech is loud and not in silence", async () => {
    const r = rig(async () => "x");
    await r.play(join(silence(600), burst(500), silence(1200, 3)));
    expect(r.speaking[0]).toBe(true);
    expect(r.speaking.at(-1)).toBe(false);
    for (let i = 1; i < r.speaking.length; i++) expect(r.speaking[i]).not.toBe(r.speaking[i - 1]);
  });
});
