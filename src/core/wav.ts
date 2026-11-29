import { readFileSync } from "node:fs";
import path from "node:path";
import { SAMPLE_RATE } from "./voice";

// WAV layout: a 12-byte RIFF header, then chunks of [4-byte id, 4-byte size, body].
const RIFF_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const CHUNK_ID_BYTES = 4;
// Offsets inside the "fmt " chunk body.
const FMT_AUDIO_FORMAT = 0;
const FMT_CHANNELS = 2;
const FMT_SAMPLE_RATE = 4;
const FMT_BITS_PER_SAMPLE = 14;
const PCM_FORMAT = 1;
const MONO = 1;
const BITS = 16;
const BYTES_PER_SAMPLE = BITS / 8;
const INT16_SCALE = 32768;
const HZ_PER_KHZ = 1000;

/** Why a WAV was refused; the text is safe to show a caller (no paths). */
export class WavError extends Error {}

const RIFF_ID = "RIFF";
const WAVE_ID = "WAVE";
const WAVE_ID_OFFSET = 8;
const FMT_MIN_BYTES = 16;

/** 16 kHz mono 16-bit PCM WAV bytes → samples. Throws WavError for anything else, including a cut-off file. */
export function parseWav(b: Buffer): Float32Array {
  const unsupported = new WavError(`expected ${SAMPLE_RATE / HZ_PER_KHZ} kHz mono 16-bit PCM WAV`);
  const magic = b.length >= RIFF_HEADER_BYTES && b.toString("ascii", 0, CHUNK_ID_BYTES) === RIFF_ID && b.toString("ascii", WAVE_ID_OFFSET, WAVE_ID_OFFSET + CHUNK_ID_BYTES) === WAVE_ID;
  if (!magic) throw unsupported;
  let fmtOk = false;
  for (let off = RIFF_HEADER_BYTES; off + CHUNK_HEADER_BYTES <= b.length; ) {
    const id = b.toString("ascii", off, off + CHUNK_ID_BYTES);
    const size = b.readUInt32LE(off + CHUNK_ID_BYTES);
    const body = off + CHUNK_HEADER_BYTES;
    if (id === "fmt ") {
      if (size < FMT_MIN_BYTES || body + FMT_MIN_BYTES > b.length) throw unsupported;
      fmtOk =
        b.readUInt16LE(body + FMT_AUDIO_FORMAT) === PCM_FORMAT &&
        b.readUInt16LE(body + FMT_CHANNELS) === MONO &&
        b.readUInt32LE(body + FMT_SAMPLE_RATE) === SAMPLE_RATE &&
        b.readUInt16LE(body + FMT_BITS_PER_SAMPLE) === BITS;
    } else if (id === "data") {
      if (!fmtOk) break;
      if (body + size > b.length) throw new WavError("the WAV is cut off");
      const samples = new Float32Array(Math.floor(size / BYTES_PER_SAMPLE));
      for (let i = 0; i < samples.length; i++) samples[i] = b.readInt16LE(body + BYTES_PER_SAMPLE * i) / INT16_SCALE;
      return samples;
    }
    off = body + size + (size % 2); // Chunks are padded to an even length.
  }
  throw unsupported;
}

/** A WAV file → samples, decoded here as the app's recorder would hand them over. */
export function readWav(file: string): Float32Array {
  try {
    return parseWav(readFileSync(file));
  } catch (err) {
    if (err instanceof WavError) throw new Error(`${path.basename(file)}: ${err.message}`);
    throw err;
  }
}
