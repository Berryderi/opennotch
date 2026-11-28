// The noise bed: a constant, very quiet noise played on the clip output so VoiceOS on BlackHole never sees ~1.1 s of
// digital silence (its "no signal" watchdog stops listening). PURE (no imports, erasable TypeScript) for node --test.

export const NOISE_DEFAULT_DB = -50;
export const NOISE_SECONDS = 2;
export const NOISE_RATE = 22050;
const INT16_MAX = 32767;

/** dBFS to linear amplitude: -50 dB -> 10^(-50/20) ≈ 0.00316. */
export function dbToAmplitude(db: number): number {
  return Math.pow(10, db / 20);
}

/** The 44-byte header of a mono 16-bit PCM WAV with `dataBytes` of samples. */
export function wavHeader(dataBytes: number, rate: number): Uint8Array {
  const h = new Uint8Array(44);
  const v = new DataView(h.buffer);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  str(36, "data");
  v.setUint32(40, dataBytes, true);
  return h;
}

/**
 * A white-noise WAV (header + samples) at `amplitude` (0..1 of full scale). Seeded, so the same every time.
 * Samples are never all zero: even at -90 dB a sample is at least 1 LSB, so the output is never digital silence.
 */
export function noiseWav(amplitude: number, seconds = NOISE_SECONDS, rate = NOISE_RATE, seed = 1): Uint8Array {
  const n = Math.round(seconds * rate);
  const out = new Uint8Array(44 + n * 2);
  out.set(wavHeader(n * 2, rate), 0);
  const v = new DataView(out.buffer);
  const peak = Math.max(1, Math.round(Math.min(1, Math.max(0, amplitude)) * INT16_MAX));
  let a = seed >>> 0;
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) >>> 0; // mulberry32
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296; // [0, 1)
    v.setInt16(44 + i * 2, Math.round((u * 2 - 1) * peak) || (i % 2 ? 1 : -1), true);
  }
  return out;
}

/** ?noise=: "off" -> null (no noise bed); a dB value <= 0 (e.g. -50, -40) -> that; anything else -> the default. */
export function parseNoiseDb(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return NOISE_DEFAULT_DB;
  const s = raw.trim().toLowerCase();
  if (s === "off" || s === "0ff" || s === "none") return null;
  const db = Number(s.replace(/db$/, ""));
  return Number.isFinite(db) && db <= 0 && db >= -120 ? db : NOISE_DEFAULT_DB;
}
