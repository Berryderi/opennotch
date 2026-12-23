// Helpers for the Desk pages. Server data is untrusted: every read tolerates junk.
import type { DeskStatus } from "@/lib/desk/client";
import type { ReplyCard } from "@/lib/desk/jev";

export const CODE_LEN = 6;
export const CAPTURE_GRACE_MS = 15_000;
/** A capture that failed or ended by itself (PC locked, waking, display reset) is tried again after this long. */
export const CAPTURE_RETRY_MS = 5_000;

/** A brief disconnect keeps an existing stream alive. Before the first phone there's nothing to keep. */
export function captureDecision(phoneOnline: boolean | null, sincePhoneMs: number | null, stopped: boolean, sinceFailureMs: number | null = null): "stream" | "pause" | "keep" {
  if (stopped || phoneOnline == null) return "keep";
  if (phoneOnline) return sinceFailureMs !== null && sinceFailureMs < CAPTURE_RETRY_MS ? "keep" : "stream";
  return sincePhoneMs === null || sincePhoneMs >= CAPTURE_GRACE_MS ? "pause" : "keep";
}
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

/** What the phone's foot shows: the latest answer, a question's card with its own words, and a due reminder. */
export type Shown = { caption: string | null; card: { id: number; card: ReplyCard; text: string } | null; reminder: Reminder | null };
/** `sentBefore`: the newest clip sent when it arrived. `over`: to be removed once it has been said. */
export type Reminder = { id: number; text: string; sentBefore: number; saying: boolean; over: boolean };
/** A reminder line is removed after this long at the latest. */
export const REMINDER_SHOWN_MS = 10 * 60_000;

/** Its time is up: gone, but never while it is being said. */
export const endReminder = (r: Reminder | null): Reminder | null => (r?.saying ? { ...r, over: true } : null);
/** Reminder `id` has been said (or will not be). */
export const reminderSaid = (r: Reminder | null, id: number): Reminder | null => (r?.id !== id ? r : r.over ? null : { ...r, saying: false });

/** A reminder has its own line: nothing that arrives may change the words under a card's buttons. */
export function showReply(shown: Shown, reply: { id: number; sayId?: number | null; text: string; card?: ReplyCard; reminder?: number }, newestSent = 0): Shown {
  if (reply.reminder !== undefined) return { ...shown, reminder: { id: reply.id, text: reply.text, sentBefore: newestSent, saying: true, over: false } };
  const newer = shown.reminder !== null && (reply.sayId ?? 0) > shown.reminder.sentBefore;
  return { caption: reply.text, card: reply.card ? { id: reply.id, card: reply.card, text: reply.text } : null, reminder: newer ? endReminder(shown.reminder) : shown.reminder };
}

/** A number kept across reloads, and in memory when storage is off. */
export function rememberedNumber(key: string, storage: () => Pick<Storage, "getItem" | "setItem">) {
  let memory = 0;
  return {
    get(): number {
      try {
        return Math.max(memory, Number(storage().getItem(key)) || 0);
      } catch {
        return memory;
      }
    },
    set(value: number): void {
      memory = value;
      try {
        storage().setItem(key, String(value));
      } catch {}
    },
  };
}

/** The oldest kept reminder that is newer than the last one posted. */
export const nextReminder = <N extends { at: number }>(kept: readonly N[], posted: number): N | undefined =>
  kept.filter((n) => n.at > posted).sort((a, b) => a.at - b.at)[0];

/** A due reminder newer than the last one this phone showed (kept across reloads). */
export const isNewReminder = (at: number | undefined, lastShown: number): boolean => at !== undefined && at > lastShown;

export const BACKOFF_MIN_MS = 2_000;
export const BACKOFF_MAX_MS = 30_000;
/** Reconnect wait after a failed request: 2 s, then doubling up to 30 s (0 = the last request worked). */
export const nextBackoff = (ms: number): number => (ms > 0 ? Math.min(BACKOFF_MAX_MS, ms * 2) : BACKOFF_MIN_MS);

/** What the phone says when the PC refuses its pairing (DeskError.reason from the 401). */
export function refusedNotice(reason: string | undefined): string {
  if (reason === "removed") return "This phone was removed on your PC. Enter a new code to pair again.";
  if (reason === "expired") return "This pairing expired after 90 days unused. Enter a new code to pair again.";
  return "Your PC doesn't know this phone any more. Enter the code on your PC to pair again.";
}

/* ---- Phone mic (#28): on only while talking ---- */
/** After a recording the mic stays open this long, so a quick follow-up starts at once. Never longer. */
export const MIC_WARM_MS = 3_000;
/** localStorage key for the "Mic on/off" switch. */
export const MIC_KEY = "desk-mic";
/** The switch is on unless the phone saved "off" (also on when storage is empty or unreadable). */
export const micAllowed = (stored: string | null | undefined): boolean => stored !== "off";
/** Leaving the page (another app, screen off, tab closed) turns the mic and any recording off. */
export const goesQuiet = (eventType: string, visibility: string | undefined): boolean =>
  eventType === "pagehide" || (eventType === "visibilitychange" && visibility === "hidden");

type MicTrack = { stop(): void };
type MicStream = { getTracks(): MicTrack[] };
type MicKeeperOpts = { warmMs?: number; schedule?: (fn: () => void, ms: number) => unknown; cancel?: (handle: unknown) => void };

/** Holds the phone's mic stream: opened on a press (`get`), closed a moment after the recording (`done`), or at once
 *  (`off`: page hidden, switch off, unmount). While disabled, `get` never asks for the mic. A stream that arrives
 *  after `off` was called is closed straight away and not used. */
export function micKeeper<S extends MicStream>(open: () => Promise<S>, opts: MicKeeperOpts = {}) {
  const warmMs = opts.warmMs ?? MIC_WARM_MS;
  const schedule = opts.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = opts.cancel ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let stream: S | null = null;
  let pending: Promise<S> | null = null;
  let timer: unknown = null;
  let enabled = true;
  let turn = 0; // goes up on every off(): a getUserMedia still in flight from before is then thrown away
  const stopTimer = () => {
    if (timer !== null) cancel(timer);
    timer = null;
  };
  const close = (s: S | null) => s?.getTracks().forEach((t) => t.stop());
  const off = () => {
    turn++;
    pending = null; // a press after this opens a fresh stream; the one in flight is closed when it lands
    stopTimer();
    close(stream);
    stream = null;
  };
  return {
    get stream() {
      return stream;
    },
    get enabled() {
      return enabled;
    },
    setEnabled(on: boolean) {
      enabled = on;
      if (!on) off();
    },
    /** The open stream, opening it if needed; null while disabled or when `off` was called meanwhile. Throws if open() fails. */
    async get(): Promise<S | null> {
      if (!enabled) return null;
      stopTimer();
      if (stream) return stream;
      const t = turn;
      pending ??= open();
      let s: S;
      const p = pending;
      try {
        s = await p;
      } finally {
        if (pending === p) pending = null;
      }
      if (t !== turn || !enabled) {
        close(s);
        return null;
      }
      stream = s;
      return s;
    },
    /** A recording ended: close the mic after the warm period (at once if warmMs is 0). */
    done() {
      stopTimer();
      if (!stream) return;
      if (warmMs <= 0) return off();
      timer = schedule(() => {
        timer = null;
        off();
      }, warmMs);
    },
    off,
  };
}

export type ClipFate = "send" | "drop" | "short";
/** What happens to a clip when its recorder stops (#28 review): dropped when the page was left or the mic switched off
 *  at any point before the stop was handled (even after the button was released), too short = a slip of the thumb. */
export function clipFate(c: { discarded: boolean; hidden: boolean; micOn: boolean; ms: number }): ClipFate {
  if (c.discarded || c.hidden || !c.micOn) return "drop";
  return c.ms < MIN_CLIP_MS ? "short" : "send";
}

/** Runs `start` (make and start the recorder); if it throws, the mic is closed at once instead of staying live. */
export function startOrRelease(keeper: { off(): void }, start: () => void): boolean {
  try {
    start();
    return true;
  } catch {
    keeper.off();
    return false;
  }
}

export type TapOutcome = "sent" | "stale" | "retry";
/** After a card tap's POST (#29 review): sent (or 409: that card is no longer the question) keeps the card's buttons
 *  locked; any other failure (no network, 5xx) unlocks them so the same tap can be tried again. */
export function tapOutcome(httpStatus: number | null): TapOutcome {
  if (httpStatus === null) return "sent";
  return httpStatus === 409 ? "stale" : "retry";
}

/** The PC page points out a pairing for this long, so one the owner did not make is noticed. */
export const NEW_PHONE_MS = 5 * 60 * 1000;
export const newPhones = <T extends { pairedAt: number }>(devices: T[], now: number): T[] => devices.filter((d) => now - d.pairedAt < NEW_PHONE_MS);

/** The newest clip this phone sent; `open`: its last reply is not here yet. */
export type Asked = { id: number; open: boolean } | null;
/** The last reply to clip `sayId` came: that clip, and any sent before it, is answered. */
export const answered = (asked: Asked, sayId: number): Asked => (asked?.open && sayId >= asked.id ? { id: asked.id, open: false } : asked);
/** The Stop button: while a command runs or waits on a card, unless that card has its own stop. */
export function stopShown(asked: Asked, card: ReplyCard | null): boolean {
  if (!asked) return false;
  if (card?.kind === "confirm") return card.no !== "stop";
  return card?.kind === "choices" || asked.open;
}
