// Desk (VoiceOS from your phone): typed browser helpers for the /api/desk/* contract in
// notes/briefs/desk-lock.md. The host page (/desk/host, on the Mac) and the phone page (/desk) both import these.
// Every call except createSession() needs the 6-digit pairing code; a wrong or expired code throws DeskError(401).
import { cleanCard, type ReplyCard } from "./jev";

export const DESK_CODE_HEADER = "x-desk-code";

export type DeskStatus = {
  engine?: "mac" | "jev"; // who answers the clips: VoiceOS on the Mac (default) or jev on the PC
  hostOnline: boolean; phoneOnline: boolean; fps: number;
  lastFrameAt: number | null; lastSayAt: number | null; lastPlayedAt: number | null; lastReplyAt: number | null; // epoch ms
  screens?: DeskScreen[]; // the computer's monitors, left to right (desktop app); missing or empty = one screen
  screen?: number; // the one the phone looks at
};
export type DeskScreen = { label: string; width: number; height: number };
export type DeskFrame = { seq: number; blob: Blob };
/** at = when the phone sent it (server clock). text: a tapped answer instead of audio ("confirm", "no", "stop", "1".."9");
 *  expect: the exact question of the card it answers (set by the server from the card's reply). */
export type DeskClip = { id: number; blob: Blob; type: string; at?: number | null; text?: string; expect?: string };
/** VoiceOS's spoken answer recorded on the Mac; sayId = the phone clip it answers (null if unknown). */
export type DeskReply = DeskClip & { sayId: number | null; text?: string; card?: ReplyCard }; // text: a text reply (jev), spoken by the phone; card: how to show it

/** status 401 = wrong/expired code (go back to pairing), 403 = not from the Mac, 413 = too big. */
export class DeskError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "DeskError";
  }
}

async function call(path: string, code: string | null, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (code) headers.set(DESK_CODE_HEADER, code);
  const res = await fetch(path, { ...init, headers, cache: "no-store" });
  if (!res.ok && res.status !== 204) {
    const text = await res.text().catch(() => "");
    let message = text;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {}
    throw new DeskError(res.status, message || `Desk request failed (${res.status})`);
  }
  return res;
}

/** Mac only (the server refuses other hosts): starts a new session and returns its pairing code. */
export async function createSession(engine?: "jev"): Promise<{ code: string }> {
  return (await call(engine ? `/api/desk/session?engine=${engine}` : "/api/desk/session", null, { method: "POST" })).json();
}

/** Host: upload one JPEG frame (<= 600 KB). */
export async function postFrame(code: string, jpeg: Blob): Promise<{ seq: number }> {
  return (await call("/api/desk/frame", code, { method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg })).json();
}

/** Phone: the next frame newer than `after` (long-poll, up to 5 s). null = no new frame yet: call again. */
export async function nextFrame(code: string, after: number, signal?: AbortSignal): Promise<DeskFrame | null> {
  const res = await call(`/api/desk/frame?after=${after}`, code, { signal });
  if (res.status === 204) return null;
  return { seq: Number(res.headers.get("x-seq")), blob: await res.blob() };
}

/** Phone: send one recorded voice clip (audio/*, <= 3 MB). */
export async function postSay(code: string, audio: Blob): Promise<{ id: number }> {
  return (await call("/api/desk/say", code, { method: "POST", headers: { "content-type": audio.type || "audio/webm" }, body: audio })).json();
}

/** Phone: answer the card of text reply `replyId` with a tap, as if the word was said ("confirm", "no", "stop" or a
 *  choice "1".."9"). 409 (DeskError): that card is no longer the question. */
export async function postSayText(code: string, text: string, replyId: number): Promise<{ id: number }> {
  return (await call("/api/desk/say", code, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, replyId }) })).json();
}

/** Host: the next clip newer than `after` (long-poll, up to 25 s). null = nothing yet: call again. */
export async function nextSay(code: string, after: number, signal?: AbortSignal): Promise<DeskClip | null> {
  const res = await call(`/api/desk/say?after=${after}`, code, { signal });
  if (res.status === 204) return null;
  const type = res.headers.get("content-type") ?? "audio/webm";
  const at = Number(res.headers.get("x-at"));
  const clip: DeskClip = { id: Number(res.headers.get("x-id")), blob: await res.blob(), type, at: Number.isFinite(at) && at > 0 ? at : null };
  if (type.startsWith("application/json")) {
    try {
      const tap = JSON.parse(await clip.blob.text()) as { text?: unknown; expect?: unknown };
      if (typeof tap.text === "string") clip.text = tap.text;
      if (typeof tap.expect === "string") clip.expect = tap.expect;
    } catch {
      /* not a tapped answer: the host skips it */
    }
  }
  return clip;
}

/** Host: send VoiceOS's spoken answer (recorded from the Mac mic) for the clip `sayId` (audio/*, <= 3 MB). */
export async function postReply(code: string, audio: Blob, sayId?: number): Promise<{ id: number }> {
  const headers: Record<string, string> = { "content-type": audio.type || "audio/webm" };
  if (sayId !== undefined) headers["x-say-id"] = String(sayId);
  return (await call("/api/desk/reply", code, { method: "POST", headers, body: audio })).json();
}

/** Host (jev engine): send the reply as text (<= 4 KB) for the clip `sayId`, with its card (optional, #29). */
export async function postReplyText(code: string, text: string, sayId?: number, card?: ReplyCard): Promise<{ id: number }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (sayId !== undefined) headers["x-say-id"] = String(sayId);
  return (await call("/api/desk/reply", code, { method: "POST", headers, body: JSON.stringify(card ? { text, card } : { text }) })).json();
}

/** Phone: the next reply newer than `after` (long-poll, up to 25 s). null = nothing yet: call again. */
export async function nextReply(code: string, after: number, signal?: AbortSignal): Promise<DeskReply | null> {
  const res = await call(`/api/desk/reply?after=${after}`, code, { signal });
  if (res.status === 204) return null;
  const sayId = res.headers.get("x-say-id");
  const type = res.headers.get("content-type") ?? "audio/webm";
  const blob = await res.blob();
  const reply: DeskReply = { id: Number(res.headers.get("x-id")), sayId: sayId ? Number(sayId) : null, blob, type };
  if (type.startsWith("application/json")) {
    const body = JSON.parse(await blob.text()) as { text?: unknown; card?: unknown };
    if (typeof body.text === "string") reply.text = body.text;
    const card = cleanCard(body.card);
    if (card && reply.text !== undefined) reply.card = card;
  }
  return reply;
}

/** Host (desktop app): its monitors, left to right. Only the computer itself may send this. */
export async function postScreens(code: string, screens: DeskScreen[]): Promise<{ screens: DeskScreen[]; screen: number }> {
  return (await call("/api/desk/screens", code, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screens }) })).json();
}

/** Phone: show monitor `index` (0 = the leftmost). The host switches what it streams. */
export async function chooseScreen(code: string, index: number): Promise<{ screen: number }> {
  return (await call("/api/desk/screen", code, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ index }) })).json();
}

/** Phone: the text reply `id` in the computer's friendly voice (a WAV), or null when it has none (use the phone's own). */
export async function fetchSpeech(code: string, id: number, signal?: AbortSignal): Promise<Blob | null> {
  try {
    return await (await call(`/api/desk/speech?id=${id}`, code, { signal })).blob();
  } catch {
    return null; // no voice, a dropped request or an ended code (the reply loop handles that one)
  }
}

/** Host: the clip finished playing on the Mac (the phone then shows "Mac heard you"). */
export async function markPlayed(code: string, id: number): Promise<{ ok: true }> {
  return (await call("/api/desk/played", code, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })).json();
}

/** Both: who is online (seen in the last 5 s), frames per second, and the latest frame/say/played times. */
export async function status(code: string): Promise<DeskStatus> {
  return (await call("/api/desk/status", code)).json();
}

/** Host (jev engine): the bridge's /v1/health ({ok, voiceOn, speechReady}); throws DeskError(503) when jev's bridge is off. */
export async function jevHealth(): Promise<{ ok: boolean; voiceOn?: boolean; speechReady?: boolean }> {
  return (await call("/api/desk/jev", null)).json();
}

/** What jev made of one utterance. */
export type JevResult = { heard?: string; replies?: string[]; ok?: boolean };

/** Host (jev engine): send one 16 kHz mono PCM16 WAV to jev and get what it heard and said back. */
export async function postJev(wav: Blob): Promise<JevResult> {
  return (await call("/api/desk/jev", null, { method: "POST", headers: { "content-type": "audio/wav" }, body: wav })).json();
}

/** Host (jev engine): a tapped answer from the phone ("confirm", "no", "stop", "1".."9"), run as if it was said, but
 *  only while `expect` (the card's exact question) is still the question jev has open. */
export async function postJevText(text: string, expect: string): Promise<JevResult> {
  return (await call("/api/desk/jev", null, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, expect }) })).json();
}
