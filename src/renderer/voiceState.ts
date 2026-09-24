import type { VoiceStatus } from "../core/types";

/** `attempt` counts listening sessions, so text from a cancelled one can be told apart. */
export type Voice =
  | { kind: "idle"; attempt: number }
  | { kind: "needsModel"; attempt: number }
  | { kind: "downloading"; fraction: number; attempt: number }
  | { kind: "listening"; startedAt: number; attempt: number }
  | { kind: "recognising"; attempt: number }
  | { kind: "message"; text: string; attempt: number };

/** What the bar must do after a press: open the mic, close it and send the audio, or fetch the model. */
export type VoiceEffect = "none" | "start" | "stop" | "download";

/** Rounded from the model's 123,967,539 bytes (voiceModel.ts). */
const DOWNLOAD_MB = 124;
const PERCENT = 100;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

export const idleVoice = (): Voice => ({ kind: "idle", attempt: 0 });

export function press(v: Voice, status: VoiceStatus, now: number): { voice: Voice; effect: VoiceEffect } {
  switch (v.kind) {
    case "listening":
      return { voice: { kind: "recognising", attempt: v.attempt }, effect: "stop" };
    case "recognising":
      return { voice: v, effect: "none" };
    case "needsModel":
      return { voice: { kind: "downloading", fraction: 0, attempt: v.attempt }, effect: "download" };
    case "downloading":
      return { voice: v, effect: "none" };
    case "idle":
    case "message":
      if (status === "missing") return { voice: { kind: "needsModel", attempt: v.attempt }, effect: "none" };
      if (status === "downloading") return { voice: { kind: "downloading", fraction: 0, attempt: v.attempt }, effect: "none" };
      return { voice: { kind: "listening", startedAt: now, attempt: v.attempt + 1 }, effect: "start" };
  }
}

/** Esc stops voice first; only when there is nothing to stop does it close the bar. */
export function escape(v: Voice): { voice: Voice; cancelled: boolean } {
  if (v.kind === "listening" || v.kind === "recognising") return { voice: { kind: "idle", attempt: v.attempt }, cancelled: true };
  return { voice: v, cancelled: false };
}

/** The text for `attempt` arrived; null if that attempt was cancelled or superseded. */
export function recognised(v: Voice, attempt: number): Voice | null {
  return v.kind === "recognising" && v.attempt === attempt ? { kind: "idle", attempt } : null;
}

/** A line for the hint (an error, or "voice is ready"); the next press starts listening. */
export const message = (v: Voice, text: string): Voice => ({ kind: "message", text, attempt: v.attempt });

export const progress = (v: Voice, fraction: number): Voice => (v.kind === "downloading" ? { ...v, fraction } : v);

/** The hint line while voice has something to say; null = the bar's usual hints. */
export function voiceHint(v: Voice, now: number): string | null {
  switch (v.kind) {
    case "idle":
      return null;
    case "needsModel":
      return `Voice needs a one-time ${DOWNLOAD_MB} MB download. Ctrl+M to download.`;
    case "downloading":
      return `Downloading voice model… ${Math.round(v.fraction * PERCENT)}%`;
    case "listening": {
      const seconds = Math.floor((now - v.startedAt) / MS_PER_SECOND);
      const clock = `${Math.floor(seconds / SECONDS_PER_MINUTE)}:${String(seconds % SECONDS_PER_MINUTE).padStart(2, "0")}`;
      return `Listening… ${clock} · say "and" between things · Ctrl+M stop · Esc cancel`;
    }
    case "recognising":
      return "Turning speech into text…";
    case "message":
      return v.text;
  }
}

/** Speech is added after anything already typed, so a list can be built from both. */
export function appendSpoken(existing: string, spoken: string): string {
  const head = existing.replace(/[\s,]+$/, "").trim();
  if (!spoken) return existing;
  return head ? `${head}, ${spoken}` : spoken;
}

/** getUserMedia's DOMException names, in words. */
export function micErrorMessage(errorName: string, windows: boolean): string {
  switch (errorName) {
    case "NotFoundError":
    case "OverconstrainedError":
      return "No microphone found.";
    case "NotAllowedError":
    case "SecurityError":
      return windows
        ? "Microphone access is off. Turn it on in Windows Settings › Privacy & security › Microphone."
        : "Microphone access is off. Turn it on in Settings › Privacy › Microphone.";
    case "NotReadableError":
      return "The microphone is busy or unavailable.";
    default:
      return "Couldn't start the microphone.";
  }
}
