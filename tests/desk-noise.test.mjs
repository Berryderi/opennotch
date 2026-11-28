import test from "node:test";
import assert from "node:assert/strict";
import { NOISE_DEFAULT_DB, dbToAmplitude, noiseWav, parseNoiseDb, wavHeader } from "../src/components/desk/noise.ts";

const ascii = (bytes, from, len) => String.fromCharCode(...bytes.slice(from, from + len));

test("dB to amplitude: 0 dB = 1, -20 dB = 0.1, -50 dB ≈ 0.00316", () => {
  assert.equal(dbToAmplitude(0), 1);
  assert.ok(Math.abs(dbToAmplitude(-20) - 0.1) < 1e-12);
  assert.ok(Math.abs(dbToAmplitude(-50) - 0.0031622776601683794) < 1e-15);
  assert.equal(NOISE_DEFAULT_DB, -50);
});

test("WAV header: RIFF/WAVE, PCM mono 16-bit, rate, byte rate, sizes", () => {
  const h = wavHeader(88200, 22050);
  const v = new DataView(h.buffer);
  assert.equal(h.length, 44);
  assert.equal(ascii(h, 0, 4), "RIFF");
  assert.equal(v.getUint32(4, true), 36 + 88200);
  assert.equal(ascii(h, 8, 8), "WAVEfmt ");
  assert.deepEqual([v.getUint32(16, true), v.getUint16(20, true), v.getUint16(22, true)], [16, 1, 1]);
  assert.deepEqual([v.getUint32(24, true), v.getUint32(28, true), v.getUint16(32, true), v.getUint16(34, true)], [22050, 44100, 2, 16]);
  assert.equal(ascii(h, 36, 4), "data");
  assert.equal(v.getUint32(40, true), 88200);
});

test("noise WAV: 2 s at 22.05 kHz, peak at the asked level, never digital silence, deterministic", () => {
  const wav = noiseWav(dbToAmplitude(-50));
  assert.equal(wav.length, 44 + 2 * 22050 * 2);
  const v = new DataView(wav.buffer);
  let max = 0;
  let zeros = 0;
  for (let i = 44; i < wav.length; i += 2) {
    const s = v.getInt16(i, true);
    max = Math.max(max, Math.abs(s));
    if (s === 0) zeros++;
  }
  assert.ok(max <= Math.round(0.0031622776601683794 * 32767) && max >= 90, `peak ${max}`);
  assert.equal(zeros, 0);
  assert.deepEqual(noiseWav(dbToAmplitude(-50)), wav);
  // even far below one LSB, the samples are +-1, not silence
  const tiny = new DataView(noiseWav(dbToAmplitude(-120), 0.01).buffer);
  for (let i = 44; i < tiny.byteLength; i += 2) assert.notEqual(tiny.getInt16(i, true), 0);
});

test("?noise=: default -50, a dB value, off, junk falls back to the default", () => {
  assert.equal(parseNoiseDb(null), -50);
  assert.equal(parseNoiseDb(""), -50);
  assert.equal(parseNoiseDb("-40"), -40);
  assert.equal(parseNoiseDb("-60dB"), -60);
  assert.equal(parseNoiseDb("0"), 0);
  assert.equal(parseNoiseDb("off"), null);
  assert.equal(parseNoiseDb("OFF"), null);
  for (const junk of ["loud", "10", "-500"]) assert.equal(parseNoiseDb(junk), -50, junk);
});
