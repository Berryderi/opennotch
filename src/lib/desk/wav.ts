// Pure WAV encoder for the jev bridge (no imports, erasable TypeScript, so node --test runs it).
// jev-launcher wants RIFF WAV, PCM 16-bit, mono, 16 kHz, at most 30 s (pocketnotch-jev-contract.md).

export const JEV_RATE = 16_000;
export const JEV_MAX_SECONDS = 30;

/** Average all channels into one. No channels -> empty. */
export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  if (!channels.length) return new Float32Array(0);
  const out = new Float32Array(channels[0].length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels.length;
  return out;
}

/** Float samples (-1..1) -> a mono PCM16 WAV. Out-of-range values clip, NaN is silence, and at most maxSeconds are kept. */
export function encodeWavPcm16(samples: Float32Array, rate = JEV_RATE, maxSeconds = JEV_MAX_SECONDS): Uint8Array {
  const n = Math.min(samples.length, Math.floor(rate * maxSeconds));
  const data = n * 2;
  const out = new Uint8Array(44 + data);
  const v = new DataView(out.buffer);
  const str = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, data, true);
  for (let i = 0; i < n; i++) {
    const x = Number.isNaN(samples[i]) ? 0 : Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? Math.round(x * 32768) : Math.round(x * 32767), true);
  }
  return out;
}
