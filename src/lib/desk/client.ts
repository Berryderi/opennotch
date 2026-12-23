// Desk (VoiceOS from your phone): typed browser helpers for the /api/desk/* contract in
// notes/briefs/desk-lock.md. The host page (/desk/host, on the Mac) and the phone page (/desk) both import these.
// Every call except createSession() needs the 6-digit pairing code, or PAIRED from a phone that paired once (its
// HttpOnly cookie goes with the request; this file never sees it). A wrong code or a removed phone throws DeskError(401).
// The calls marked "Host" also need to come from the PC itself (the app's window): a phone or a code alone gets 403.
import { cleanCard, type ReplyCard } from "./jev";

export const DESK_CODE_HEADER = "x-desk-code";
/** Sent with every call from a paired phone: the server only accepts the cookie with it (a CSRF guard). */
export const DEVICE_HEADER = "x-opennotch-device";
export type Paired = { paired: true };
export const PAIRED: Paired = { paired: true };
/** The 6-digit code (the PC page, test scripts) or PAIRED (a paired phone). */
export type DeskAuth = string | Paired;
export type DeskDevice = { id: string; name: string; pairedAt: number; lastSeenAt: number | null; online: boolean };

export type DeskStatus = {
  engine?: "mac" | "jev"; // who answers the clips: VoiceOS on the Mac (default) or jev on the PC
  hostOnline: boolean; phoneOnline: boolean; fps: number;
  lastFrameAt: number | null; lastSayAt: number | null; lastPlayedAt: number | null; lastReplyAt: number | null; // epoch ms
  screens?: DeskScreen[]; // the computer's monitors, left to right (desktop app); missing or empty = one screen
  screen?: number; // the one the phone looks at
  pcName?: string; // this computer's name ("Connected to <PC name>")
  device?: { id: string; name: string }; // the paired phone asking (PAIRED calls only)
  pairCode?: string; // the code to show for the next phone; only the PC itself is told
};
export type DeskScreen = { label: string; width: number; height: number };
export type DeskFrame = { seq: number; blob: Blob };
/** at = when the phone sent it (server clock). text: a tapped answer instead of audio ("confirm", "no", "stop", "1".."9");
 *  expect: the exact question of the card it answers (set by the server from the card's reply). */
export type DeskClip = { id: number; blob: Blob; type: string; at?: number | null; text?: string; expect?: string; stops?: number }; // stops: the Stop button, pressed for that clip
/** VoiceOS's spoken answer recorded on the Mac; sayId = the phone clip it answers (null if unknown). */
export type DeskReply = DeskClip & { sayId: number | null; text?: string; card?: ReplyCard; reminder?: number; more?: boolean }; // more: not the clip's last reply; text: a text reply (jev), spoken by the phone; card: how to show it

/** Why a paired phone got a 401: removed on the PC, unused for 90 days, or not paired at all. */
export type DeskRefusal = "removed" | "expired" | "unknown";
/** status 401 = wrong/expired code or a removed phone (go back to pairing; `reason` says which for a phone),
 *  403 = not from the Mac, 409 = too many phones, 410 = a new session started while an upload arrived, 413 = too big. */
export class DeskError extends Error {
  constructor(public status: number, message: string, public reason?: DeskRefusal) {
    super(message);
    this.name = "DeskError";
  }
}

async function call(path: string, auth: DeskAuth | null, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (typeof auth === "string" && auth) headers.set(DESK_CODE_HEADER, auth);
  else if (auth && typeof auth === "object") headers.set(DEVICE_HEADER, "1");
  const res = await fetch(path, { ...init, headers, cache: "no-store", credentials: "same-origin" });
  if (!res.ok && res.status !== 204) {
    const text = await res.text().catch(() => "");
    let message = text;
    let reason: DeskRefusal | undefined;
    try {
      const body = JSON.parse(text) as { error?: string; reason?: unknown };
      message = body.error ?? text;
      if (body.reason === "removed" || body.reason === "expired" || body.reason === "unknown") reason = body.reason;
    } catch {}
    throw new DeskError(res.status, message || `Desk request failed (${res.status})`, reason);
  }
  return res;
}

/** Mac only (the server refuses other hosts): starts a new session and returns its pairing code. */
export async function createSession(engine?: "jev"): Promise<{ code: string }> {
  return (await call(engine ? `/api/desk/session?engine=${engine}` : "/api/desk/session", null, { method: "POST" })).json();
}

/** Host: upload one JPEG frame (<= 600 KB). */
export async function postFrame(auth: DeskAuth, jpeg: Blob): Promise<{ seq: number }> {
  return (await call("/api/desk/frame", auth, { method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg })).json();
}

/** Phone: the next frame newer than `after` (long-poll, up to 5 s). null = no new frame yet: call again. */
export async function nextFrame(auth: DeskAuth, after: number, signal?: AbortSignal): Promise<DeskFrame | null> {
  const res = await call(`/api/desk/frame?after=${after}`, auth, { signal });
  if (res.status === 204) return null;
  return { seq: Number(res.headers.get("x-seq")), blob: await res.blob() };
}

/** Phone: send one recorded voice clip (audio/*, <= 3 MB). */
export async function postSay(auth: DeskAuth, audio: Blob): Promise<{ id: number }> {
  return (await call("/api/desk/say", auth, { method: "POST", headers: { "content-type": audio.type || "audio/webm" }, body: audio })).json();
}

/** Phone: answer the card of text reply `replyId` with a tap, as if the word was said ("confirm", "no", "stop" or a
 *  choice "1".."9"). 409 (DeskError): that card is no longer the question. */
export async function postSayText(auth: DeskAuth, text: string, replyId: number): Promise<{ id: number }> {
  return (await call("/api/desk/say", auth, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, replyId }) })).json();
}

/** Phone: the Stop button. `stops`: the newest clip this phone sent. */
export async function postStop(auth: DeskAuth, stops: number): Promise<{ id: number }> {
  return (await call("/api/desk/say", auth, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "stop", stops }) })).json();
}

/** Host: the next clip newer than `after` (long-poll, up to 25 s). null = nothing yet: call again. */
export async function nextSay(auth: DeskAuth, after: number, signal?: AbortSignal): Promise<DeskClip | null> {
  const res = await call(`/api/desk/say?after=${after}`, auth, { signal });
  if (res.status === 204) return null;
  const type = res.headers.get("content-type") ?? "audio/webm";
  const at = Number(res.headers.get("x-at"));
  const clip: DeskClip = { id: Number(res.headers.get("x-id")), blob: await res.blob(), type, at: Number.isFinite(at) && at > 0 ? at : null };
  if (type.startsWith("application/json")) {
    try {
      const tap = JSON.parse(await clip.blob.text()) as { text?: unknown; expect?: unknown; stops?: unknown };
      if (typeof tap.text === "string") clip.text = tap.text;
      if (typeof tap.expect === "string") clip.expect = tap.expect;
      if (typeof tap.stops === "number") clip.stops = tap.stops;
    } catch {
      /* not a tapped answer: the host skips it */
    }
  }
  return clip;
}

/** Host: send VoiceOS's spoken answer (recorded from the Mac mic) for the clip `sayId` (audio/*, <= 3 MB). */
export async function postReply(auth: DeskAuth, audio: Blob, sayId?: number): Promise<{ id: number }> {
  const headers: Record<string, string> = { "content-type": audio.type || "audio/webm" };
  if (sayId !== undefined) headers["x-say-id"] = String(sayId);
  return (await call("/api/desk/reply", auth, { method: "POST", headers, body: audio })).json();
}

/** Host (jev engine): send the reply as text (<= 4 KB) for the clip `sayId`, with its card (optional, #29). */
export async function postReplyText(auth: DeskAuth, text: string, sayId?: number, card?: ReplyCard, more?: boolean): Promise<{ id: number }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (sayId !== undefined) headers["x-say-id"] = String(sayId);
  return (await call("/api/desk/reply", auth, { method: "POST", headers, body: JSON.stringify({ text, ...(card ? { card } : {}), ...(more ? { more } : {}) }) })).json();
}

/** Host: a due reminder, which answers no clip. */
export async function postReminder(auth: DeskAuth, text: string, at: number): Promise<void> {
  await call("/api/desk/reply", auth, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, reminder: at }) });
}

/** Phone: the next reply newer than `after` (long-poll, up to 25 s). null = nothing yet: call again. */
export async function nextReply(auth: DeskAuth, after: number, signal?: AbortSignal): Promise<DeskReply | null> {
  const res = await call(`/api/desk/reply?after=${after}`, auth, { signal });
  if (res.status === 204) return null;
  const sayId = res.headers.get("x-say-id");
  const type = res.headers.get("content-type") ?? "audio/webm";
  const blob = await res.blob();
  const reply: DeskReply = { id: Number(res.headers.get("x-id")), sayId: sayId ? Number(sayId) : null, blob, type };
  if (type.startsWith("application/json")) {
    const body = JSON.parse(await blob.text()) as { text?: unknown; card?: unknown; reminder?: unknown; more?: unknown };
    if (typeof body.text === "string") reply.text = body.text;
    if (typeof body.reminder === "number") reply.reminder = body.reminder;
    if (body.more === true) reply.more = true;
    const card = cleanCard(body.card);
    if (card && reply.text !== undefined) reply.card = card;
  }
  return reply;
}

/** Host (desktop app): its monitors, left to right. Only the computer itself may send this. */
export async function postScreens(auth: DeskAuth, screens: DeskScreen[]): Promise<{ screens: DeskScreen[]; screen: number }> {
  return (await call("/api/desk/screens", auth, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screens }) })).json();
}

/** Phone: show monitor `index` (0 = the leftmost). The host switches what it streams. */
export async function chooseScreen(auth: DeskAuth, index: number): Promise<{ screen: number }> {
  return (await call("/api/desk/screen", auth, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ index }) })).json();
}

/** Phone: the text reply `id` in the computer's friendly voice (a WAV), or null when it has none (use the phone's own). */
export async function fetchSpeech(auth: DeskAuth, id: number, signal?: AbortSignal): Promise<Blob | null> {
  try {
    return await (await call(`/api/desk/speech?id=${id}`, auth, { signal })).blob();
  } catch {
    return null; // no voice, a dropped request or an ended code (the reply loop handles that one)
  }
}

/** Host: the clip finished playing on the Mac (the phone then shows "Mac heard you"). */
export async function markPlayed(auth: DeskAuth, id: number): Promise<{ ok: true }> {
  return (await call("/api/desk/played", auth, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })).json();
}

/** Both: who is online (seen in the last 5 s), frames per second, and the latest frame/say/played times. */
export async function status(auth: DeskAuth): Promise<DeskStatus> {
  return (await call("/api/desk/status", auth)).json();
}

/** Host (jev engine): the bridge's /v1/health ({ok, voiceOn, speechReady, speechFailed?, notices?}); throws DeskError(503) when jev's bridge is off. */
export async function jevHealth(): Promise<{ ok: boolean; voiceOn?: boolean; speechReady?: boolean; speechFailed?: boolean; notices?: { text: string; at: number }[] }> {
  return (await call("/api/desk/jev", null)).json();
}

/** What jev made of one utterance. */
/** `stop`: what a "stop" did: ended the command, only said no to one step of it, or came after it had finished. */
export type JevResult = { heard?: string; replies?: string[]; ok?: boolean; stop?: "stopped" | "declined" | "late"; pending?: string };

/** Host: the rest of an answer jev was still working on (`pending`). Held until it is in, or a while. */
export async function getLateJev(id: string): Promise<JevResult> {
  return (await call(`/api/desk/jev?late=${encodeURIComponent(id)}`, null)).json();
}

/** Host (jev engine): send one 16 kHz mono PCM16 WAV to jev and get what it heard and said back. */
export async function postJev(wav: Blob, early = false): Promise<JevResult> {
  return (await call(`/api/desk/jev${early ? "?early=1" : ""}`, null, { method: "POST", headers: { "content-type": "audio/wav" }, body: wav })).json();
}

/** Phone: trade the code for a pairing. The server sets the HttpOnly cookie; the body never has the token.
 *  401 wrong code, 429 locked, 409 too many phones. */
export async function pair(code: string, name?: string): Promise<{ device: { id: string; name: string }; pcName: string }> {
  return (await call("/api/desk/pair", code, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(name ? { name } : {}) })).json();
}

/** Phone: remove this phone's own pairing (Forget this PC). The server clears the cookie. */
export async function forgetThisPc(): Promise<{ ok: true }> {
  return (await call("/api/desk/forget", PAIRED, { method: "POST" })).json();
}

/** PC only: the paired phones, whether pairings survive a restart (DESK_DATA_DIR set), and `unsaved`: a change
 *  (a removal) is only in memory because devices.json couldn't be written. */
export async function devices(): Promise<{ devices: DeskDevice[]; persistent: boolean; unsaved?: boolean }> {
  return (await call("/api/desk/devices", null)).json();
}

/** PC only: remove one phone. Takes effect at once (its waiting requests end). DeskError(500): removed for now, but
 *  it couldn't be saved, so a restart could bring it back. */
export async function removeDevice(id: string): Promise<{ ok: true }> {
  return (await call(`/api/desk/devices?id=${encodeURIComponent(id)}`, null, { method: "DELETE" })).json();
}

/** PC only: remove every paired phone. */
export async function removeAllDevices(): Promise<{ ok: true; removed: number }> {
  return (await call("/api/desk/devices?all=1", null, { method: "DELETE" })).json();
}

/** Host (jev engine): a tapped answer from the phone ("confirm", "no", "stop", "1".."9"), run as if it was said, but
 *  only while `expect` (the card's exact question) is still the question jev has open. */
export async function postJevText(text: string, expect: string, early = false): Promise<JevResult> {
  return (await call(`/api/desk/jev${early ? "?early=1" : ""}`, null, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, expect }) })).json();
}
