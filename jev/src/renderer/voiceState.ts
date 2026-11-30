import type { VoiceStatus } from "../core/types";

/**
 * `attempt` counts listening sessions, so text from one that ended (bar closed) can be told apart.
 * `pending` counts phrases handed to the recogniser whose text has not come back yet.
 */
export type Voice =
  | { kind: "idle"; attempt: number }
  | { kind: "needsModel"; attempt: number }
  | { kind: "downloading"; fraction: number; attempt: number }
  | { kind: "listening"; attempt: number; pending: number }
  | { kind: "recognising"; attempt: number; pending: number; thenOpen: boolean }
  | { kind: "message"; text: string; attempt: number };

/**
 * What the bar must do next: open the mic, close it keeping the phrase in progress ("stop") or
 * dropping it ("cancel"), fetch the model, or open the chips.
 */
export type VoiceEffect = "none" | "start" | "stop" | "cancel" | "download" | "open";

type Step = { voice: Voice; effect: VoiceEffect };

/** Rounded from the model's 661,288,526 bytes (voiceModel.ts). */
const DOWNLOAD_MB = 661;
const PERCENT = 100;

export const idleVoice = (): Voice => ({ kind: "idle", attempt: 0 });

const listen = (v: Voice): Step => ({ voice: { kind: "listening", attempt: v.attempt + 1, pending: 0 }, effect: "start" });

/** The bar opened: listen straight away if the model is there. */
export function opened(v: Voice, status: VoiceStatus): Step {
  if (v.kind === "downloading") return { voice: v, effect: "none" };
  if (status === "missing") return { voice: { kind: "needsModel", attempt: v.attempt }, effect: "none" };
  if (status === "downloading") return { voice: { kind: "downloading", fraction: 0, attempt: v.attempt }, effect: "none" };
  return listen(v);
}

/** Mic button or Ctrl+M: switch listening off or on, or fetch the model. */
export function press(v: Voice, status: VoiceStatus): Step {
  switch (v.kind) {
    case "listening":
      return { voice: { kind: "recognising", attempt: v.attempt, pending: v.pending, thenOpen: false }, effect: "stop" };
    case "recognising":
    case "downloading":
      return { voice: v, effect: "none" };
    case "needsModel":
      return { voice: { kind: "downloading", fraction: 0, attempt: v.attempt }, effect: "download" };
    case "idle":
    case "message":
      if (status === "missing") return { voice: { kind: "needsModel", attempt: v.attempt }, effect: "none" };
      if (status === "downloading") return { voice: { kind: "downloading", fraction: 0, attempt: v.attempt }, effect: "none" };
      return listen(v);
  }
}

/** Enter: open now, or once the words still being said or recognised are in the box. */
export function enter(v: Voice): Step {
  if (v.kind === "listening") return { voice: { kind: "recognising", attempt: v.attempt, pending: v.pending, thenOpen: true }, effect: "stop" };
  if (v.kind === "recognising") return { voice: { ...v, thenOpen: true }, effect: "none" };
  return { voice: v, effect: "open" };
}

/** A key changed the text: the microphone goes off so it does not hear the typing. */
export function typed(v: Voice): Step {
  if (v.kind === "listening") {
    const voice: Voice = v.pending > 0 ? { kind: "recognising", attempt: v.attempt, pending: v.pending, thenOpen: false } : { kind: "idle", attempt: v.attempt };
    return { voice, effect: "cancel" };
  }
  if (v.kind === "message" || v.kind === "needsModel") return { voice: { kind: "idle", attempt: v.attempt }, effect: "none" };
  return { voice: v, effect: "none" };
}

const current = (v: Voice, attempt: number): v is Extract<Voice, { kind: "listening" | "recognising" }> =>
  (v.kind === "listening" || v.kind === "recognising") && v.attempt === attempt;

/** A phrase of `attempt` went to the recogniser; null if that listening session is over. */
export function heard(v: Voice, attempt: number): Voice | null {
  return current(v, attempt) ? { ...v, pending: v.pending + 1 } : null;
}

/** The microphone is off and nothing is left to recognise: back to idle, opening if Enter asked. */
export function settle(v: Voice, attempt: number): { voice: Voice; open: boolean } {
  if (v.kind === "recognising" && v.attempt === attempt && v.pending === 0) return { voice: { kind: "idle", attempt }, open: v.thenOpen };
  return { voice: v, open: false };
}

/** A phrase's text arrived; null if its listening session is over and the text must be dropped. */
export function recognised(v: Voice, attempt: number): { voice: Voice; open: boolean } | null {
  if (!current(v, attempt)) return null;
  return settle({ ...v, pending: Math.max(0, v.pending - 1) }, attempt);
}

/**
 * Recognising a phrase of `attempt` failed; the microphone goes off. If Enter was waiting, what is
 * already in the box still opens (the rest was lost with the failure); otherwise the hint says why.
 */
export function failed(v: Voice, attempt: number, text: string): { voice: Voice; open: boolean } | null {
  if (!current(v, attempt)) return null;
  if (v.kind === "recognising" && v.thenOpen) return { voice: { kind: "idle", attempt }, open: true };
  return { voice: { kind: "message", text, attempt }, open: false };
}

/** The bar hid: voice stops, except a download, which carries on. */
export const closed = (v: Voice): Voice => (v.kind === "downloading" ? v : { kind: "idle", attempt: v.attempt });

/** A line for the hint (an error, or "voice is ready"); the next press starts listening. */
export const message = (v: Voice, text: string): Voice => ({ kind: "message", text, attempt: v.attempt });

export const progress = (v: Voice, fraction: number): Voice => (v.kind === "downloading" ? { ...v, fraction } : v);

/** The hint line while voice has something to say; null = the bar's usual hints. */
export function voiceHint(v: Voice): string | null {
  switch (v.kind) {
    case "idle":
      return null;
    case "needsModel":
      return `Voice needs a one-time ${DOWNLOAD_MB} MB download. Ctrl+M to download.`;
    case "downloading":
      return `Downloading voice model… ${Math.round(v.fraction * PERCENT)}%`;
    case "listening":
      return `Listening… say "and" between things · type or Ctrl+M to stop · Esc close`;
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
