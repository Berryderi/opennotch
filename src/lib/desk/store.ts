// Desk in-memory store: one singleton on globalThis, so it survives route-module reloads in dev and is shared by
// every /api/desk/* handler in this server process. Nothing is written to disk: frames and clips live only in RAM.
// (Paired phones live in ./devices.ts, outside this store: a new session does not unpair them.)
import { randomInt, timingSafeEqual } from "node:crypto";
import { deviceRegistry } from "./devices";
import { clampScreen, type Screen } from "./screens";

export const MAX_FRAME_BYTES = 600 * 1024;
export const MAX_SAY_BYTES = 3 * 1024 * 1024;
export const MAX_REPLY_TEXT_BYTES = 4 * 1024;
export const FRAME_WAIT_MS = 5_000;
export const SAY_WAIT_MS = 25_000;
export const ONLINE_MS = 5_000; // "online" = seen in the last 5 s (or holding a long-poll open)
const KEEP_CLIPS = 10;
const FPS_WINDOW_MS = 2_000;
// Brute-force brake on the 6-digit code: 5 wrong codes within a minute -> every code check answers 429 for 60 s.
export const MAX_BAD_CODES = 5;
export const BAD_CODE_WINDOW_MS = 60_000;
export const LOCKOUT_MS = 60_000;

export type Frame = { bytes: Uint8Array; seq: number; at: number };
export type Clip = { id: number; type: string; bytes: Uint8Array; at: number; playedAt: number | null };
/** VoiceOS's spoken answer, recorded by the host from the Mac mic after a clip played; sayId = the clip it answers. */
export type Reply = { id: number; sayId: number | null; type: string; bytes: Uint8Array; at: number; reminder?: true };
type Waiter = () => void;
export type Engine = "mac" | "jev";

type DeskStore = {
  code: string | null; // the session's first code: the PC page keeps using it for its own uploads
  pairCode: string | null; // the code the PC shows, replaced after every pairing (the same as `code` until then)
  engine: Engine; // who answers the phone's clips; set by the host when it creates the session
  frame: Frame | null;
  frameTimes: number[]; // upload times inside the fps window
  clips: Clip[];
  replies: Reply[];
  nextReplyId: number;
  nextSeq: number;
  nextClipId: number;
  frameWaiters: Set<Waiter>;
  sayWaiters: Set<Waiter>;
  replyWaiters: Set<Waiter>;
  hostSeen: number; phoneSeen: number;
  hostPolling: number; phonePolling: number; // open long-polls (they count as online)
  lastSayAt: number | null; lastPlayedAt: number | null; lastReplyAt: number | null;
  guess: Record<"away" | "pc", { badCodes: number[]; lockedUntil: number }>; // wrong codes, counted apart (checkCode)
  screens: Screen[]; // the computer's monitors, left to right (desktop app); empty = one screen, shared from a browser
  screen: number; // the monitor the phone looks at (index into screens)
};

const g = globalThis as typeof globalThis & { __desk?: DeskStore };
function fresh(): DeskStore {
  return {
    code: null, pairCode: null, engine: "mac", frame: null, frameTimes: [], clips: [], replies: [], nextReplyId: 1, nextSeq: 1, nextClipId: 1,
    frameWaiters: new Set(), sayWaiters: new Set(), replyWaiters: new Set(),
    hostSeen: 0, phoneSeen: 0, hostPolling: 0, phonePolling: 0, lastSayAt: null, lastPlayedAt: null, lastReplyAt: null,
    guess: { away: { badCodes: [], lockedUntil: 0 }, pc: { badCodes: [], lockedUntil: 0 } },
    screens: [], screen: 0,
  };
}
export const desk: DeskStore = (g.__desk ??= fresh());

const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

/** A new session replaces the old one: old code, frames and clips are dropped, open long-polls end (204). */
export function newSession(engine: Engine = "mac"): string {
  const waiters = [...desk.frameWaiters, ...desk.sayWaiters, ...desk.replyWaiters];
  Object.assign(desk, fresh());
  desk.code = sixDigits();
  desk.pairCode = desk.code;
  desk.engine = engine;
  for (const wake of waiters) wake();
  return desk.code;
}

export type CodeCheck = "ok" | "bad" | "locked";
/**
 * Who sent the code. "app": the PC's own page (fromThisMac); its wrong codes never count and it is never locked out:
 * it can make a new code anyway. "pc": another program on this computer, like an old /desk/host tab in a browser.
 * "away": the phone and the tailnet. Those two are counted apart: without this, a stale page on the PC still polling
 * with a replaced code locked the phone out over and over.
 */
export type CodeFrom = "app" | "pc" | "away";
export function checkCode(given: string | null, now = Date.now(), from: CodeFrom = "away", pairing = false): CodeCheck {
  const guess = from === "app" ? null : desk.guess[from];
  if (guess && now < guess.lockedUntil) return "locked";
  if (codeMatches(given, from, pairing)) return "ok";
  if (!guess) return "bad";
  guess.badCodes = [...guess.badCodes.filter((t) => now - t < BAD_CODE_WINDOW_MS), now];
  if (guess.badCodes.length >= MAX_BAD_CODES) {
    guess.lockedUntil = now + LOCKOUT_MS;
    guess.badCodes = [];
    return "locked";
  }
  return "bad";
}

/**
 * Is `given` right? The code shown now is. The session's first code stays good only for the PC itself, so its page keeps
 * working after a phone pairs; it pairs nothing (`pairing`). Counts nothing: checkCode does that.
 */
export function codeMatches(given: string | null, from: CodeFrom, pairing = false): boolean {
  // Six ASCII digits or it is simply wrong: other scripts' digits are longer in bytes, which timingSafeEqual throws on.
  if (!given || !/^[0-9]{6}$/.test(given)) return false;
  const is = (want: string | null) => !!want && timingSafeEqual(Buffer.from(given), Buffer.from(want));
  return is(desk.pairCode) || (!pairing && from === "app" && is(desk.code));
}

/** A code pairs one phone: the PC shows a new one, and requests still waiting on the used one end. */
export function rotatePairCode(): void {
  let next = sixDigits();
  while (next === desk.pairCode || next === desk.code) next = sixDigits();
  desk.pairCode = next;
  wakeEveryone();
}

export type DeviceCheck =
  | { result: "ok"; device: { id: string; name: string }; refreshCookie: boolean }
  | { result: "gone"; reason: "removed" | "expired" }
  | { result: "bad"; keepCookie: boolean } | { result: "locked" };
/**
 * A paired phone's token (from its cookie), sent by the Tailscale account `login`. No token ever counts toward the
 * lockout: it holds 256 random bits, so counting wrong ones only let a stale phone block new pairings. The lockout
 * protects the 6-digit code. A valid token works during a lockout; a wrong one gets 429 while its bucket is locked.
 */
export function checkDevice(token: string, now: number, from: CodeFrom, login: string | null): DeviceCheck {
  const v = deviceRegistry().verify(token, login);
  if (v.ok) return { result: "ok", device: v.device, refreshCookie: v.refreshCookie };
  if (v.reason === "removed" || v.reason === "expired") return { result: "gone", reason: v.reason };
  if (from !== "app" && now < desk.guess[from].lockedUntil) return { result: "locked" };
  // A right token from the wrong account is refused but not thrown away: a passing header fault must not unpair a phone.
  return { result: "bad", keepCookie: v.reason === "account" };
}

/** Someone lost access (a phone removed, a code used up): wake every long-poll, so each re-checks and ends if refused. */
export function wakeEveryone() {
  wakeAll(desk.frameWaiters);
  wakeAll(desk.sayWaiters);
  wakeAll(desk.replyWaiters);
}

export const seen = (who: "host" | "phone", now = Date.now()) => {
  if (who === "host") desk.hostSeen = now;
  else desk.phoneSeen = now;
};

export function putFrame(bytes: Uint8Array, now = Date.now()): number {
  desk.frame = { bytes, seq: desk.nextSeq++, at: now };
  desk.frameTimes = [...desk.frameTimes.filter((t) => now - t < FPS_WINDOW_MS), now];
  wakeAll(desk.frameWaiters);
  return desk.frame.seq;
}

export function putClip(bytes: Uint8Array, type: string, now = Date.now()): number {
  const clip: Clip = { id: desk.nextClipId++, type, bytes, at: now, playedAt: null };
  desk.clips = [...desk.clips, clip].slice(-KEEP_CLIPS);
  desk.lastSayAt = now;
  wakeAll(desk.sayWaiters);
  return clip.id;
}

/** sayId: the clip this answers; when the host does not say, the clip that played last (if any). A due reminder answers none. */
export function putReply(bytes: Uint8Array, type: string, sayId: number | null, now = Date.now(), reminder = false): number {
  const answers = reminder ? null : (sayId ?? [...desk.clips].filter((c) => c.playedAt !== null).sort((a, b) => b.playedAt! - a.playedAt!)[0]?.id ?? null);
  const reply: Reply = { id: desk.nextReplyId++, sayId: answers, type, bytes, at: now, ...(reminder ? { reminder: true as const } : {}) };
  desk.replies = [...desk.replies, reply].slice(-KEEP_CLIPS);
  desk.lastReplyAt = now;
  wakeAll(desk.replyWaiters);
  return reply.id;
}

export function markPlayed(id: number, now = Date.now()): boolean {
  const clip = desk.clips.find((c) => c.id === id);
  if (!clip) return false;
  clip.playedAt = now;
  desk.lastPlayedAt = now;
  return true;
}

export const frameAfter = (after: number) => (desk.frame && desk.frame.seq > after ? desk.frame : null);
export const clipAfter = (after: number) => desk.clips.find((c) => c.id > after) ?? null;
/** A phone was removed: a phone paired later does not get the reminders of before. */
export function dropReminders(): void {
  desk.replies = desk.replies.filter((r) => !r.reminder);
}

export const replyAfter = (after: number) => desk.replies.find((r) => r.id > after) ?? null;

function wakeAll(waiters: Set<Waiter>) {
  for (const wake of [...waiters]) wake();
}

/**
 * Long-poll helper: resolves with `pick()` as soon as it returns something, or null after `ms` (or when the
 * client goes away, a new session starts, or `allowed()` turns false: a removed phone or a used-up code).
 * `who` counts as online while it waits; `deviceId`, a paired phone, too (the PC's phone list).
 */
export async function waitFor<T>(
  waiters: Set<Waiter>,
  pick: () => T | null,
  ms: number,
  who: "host" | "phone",
  signal?: AbortSignal,
  allowed: () => boolean = () => true,
  deviceId: string | null = null,
): Promise<T | null> {
  const now = pick();
  if (now) return now;
  const polling = who === "host" ? "hostPolling" : "phonePolling";
  desk[polling]++;
  if (deviceId) deviceRegistry().pollStart(deviceId);
  try {
    return await new Promise<T | null>((resolve) => {
      const session = desk.code;
      const done = () => {
        clearTimeout(timer);
        waiters.delete(wake);
        signal?.removeEventListener("abort", done);
        resolve(desk.code === session && allowed() ? pick() : null);
      };
      const wake = () => {
        if (desk.code !== session || !allowed() || pick()) done();
      };
      const timer = setTimeout(done, ms);
      waiters.add(wake);
      signal?.addEventListener("abort", done);
      if (signal?.aborted) done();
      else wake(); // re-check after registering, so nothing that arrived in between is missed
    });
  } finally {
    desk[polling]--;
    if (deviceId) deviceRegistry().pollEnd(deviceId);
    seen(who);
  }
}

export function status(now = Date.now()) {
  const fps = desk.frameTimes.filter((t) => now - t < FPS_WINDOW_MS).length / (FPS_WINDOW_MS / 1000);
  return {
    engine: desk.engine,
    hostOnline: desk.hostPolling > 0 || now - desk.hostSeen < ONLINE_MS,
    phoneOnline: desk.phonePolling > 0 || now - desk.phoneSeen < ONLINE_MS,
    fps: Math.round(fps * 10) / 10,
    lastFrameAt: desk.frame?.at ?? null,
    lastSayAt: desk.lastSayAt,
    lastPlayedAt: desk.lastPlayedAt,
    lastReplyAt: desk.lastReplyAt,
    screens: desk.screens,
    screen: desk.screen,
  };
}

/** The host's monitor list (checked by cleanScreens); a chosen monitor that is gone becomes the last one. */
export function setScreens(screens: Screen[]): void {
  desk.screens = screens;
  desk.screen = clampScreen(desk.screen, screens.length);
}

/** The phone picked monitor `index` (checked by screenIndex); the host sees it in the status and switches. */
export function setScreen(index: number): void {
  desk.screen = clampScreen(index, desk.screens.length);
}
