// Pure helpers for the /desk phone page. Server data is untrusted: every read tolerates junk.
import type { DeskStatus } from "@/lib/desk/client";

export const CODE_LEN = 6;
export const FRESH_MS = 5000; // a frame older than this means the live view is stale
export const MAX_CLIP_MS = 60_000; // ~250 KB of opus: far under the 3 MB limit
export const MIN_CLIP_MS = 350; // shorter than this is a slip of the thumb, not speech

/** Keeps only digits, at most 6: pasted "123 456" and typed letters both end up clean. */
export const cleanCode = (input: string): string => (typeof input === "string" ? input.replace(/\D/g, "").slice(0, CODE_LEN) : "");

/** 7_400 -> "0:07". */
export function fmtTimer(ms: number): string {
  const s = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Frames per second over the last 2 s of frame arrival times (local clock). */
export function fpsFrom(times: number[], now: number, windowMs = 2000): number {
  const n = times.filter((t) => now - t <= windowMs).length;
  return Math.round((n / (windowMs / 1000)) * 10) / 10;
}

export type LinkState = "live" | "reconnecting" | "offline";
/** live = a frame arrived in the last 5 s; offline = the server says the Mac page is gone; otherwise reconnecting. */
export function linkState(s: Pick<DeskStatus, "hostOnline"> | null, lastFrameAt: number, now: number): LinkState {
  if (lastFrameAt && now - lastFrameAt <= FRESH_MS) return "live";
  if (s && s.hostOnline === false) return "offline";
  return "reconnecting";
}

/** "Played on Mac": our clip reached the server (lastSayAt moved past what it was before we sent) and the Mac played it. */
export function macHeard(prevSayAt: number | null, s: Pick<DeskStatus, "lastSayAt" | "lastPlayedAt"> | null): boolean {
  if (!s || typeof s.lastSayAt !== "number" || typeof s.lastPlayedAt !== "number") return false;
  if (prevSayAt !== null && s.lastSayAt <= prevSayAt) return false;
  return s.lastPlayedAt >= s.lastSayAt;
}

/** The first recording type this browser supports: audio/mp4 first (iOS Safari, and the Mac plays it), then webm/opus (Chrome, Android). */
export function pickMime(isSupported: (t: string) => boolean): string | undefined {
  return ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((t) => {
    try {
      return isSupported(t);
    } catch {
      return false;
    }
  });
}

/** Loudness 0..1 from AnalyserNode time-domain bytes (128 = silence), boosted so normal speech fills the meter. */
export function level(bytes: ArrayLike<number>): number {
  if (!bytes || !bytes.length) return 0;
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    const v = (bytes[i] - 128) / 128;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / bytes.length) * 4);
}

/** A tiny silent 16-bit mono WAV. Played inside the "Enable mic" tap, it unlocks later audio playback on iOS. */
export function silentWav(samples = 800, rate = 8000): Uint8Array {
  const data = samples * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, data, true);
  return new Uint8Array(buf); // samples stay 0 = silence
}

/** Only answers to clips this phone sent in this session are played (old replies on the server are skipped). */
export const isOurReply = (sayId: number | null, sent: ReadonlySet<number>): boolean => sayId !== null && sent.has(sayId);
