// POST /api/desk/say (phone, audio/* <= 3 MB) -> {id}
// Also POST application/json {text, replyId} (<= 256 B): a tapped answer to the card of text reply `replyId` (#29).
// The word must fit that card (confirm / its no-word, or 1..n); the clip then carries {text, expect}: expect = that
// reply's exact question, which jev checks is still the one open before it acts (a stale card can't answer a new one).
// 409: that card is gone or the word doesn't answer it.
// Also {text: "stop", stops} with no replyId: the phone's Stop button, `stops` = the newest clip this phone sent. Only
// the word stop goes without a card; the PC does nothing when a command newer than `stops` has started.
// GET  /api/desk/say?after=<id> (host) -> long-poll <= 25 s: 200 audio (original type) or that JSON + x-id, or 204.
import { afterParam, fail, json, readBytes, refuseUnlessThisMac, requireAuth } from "@/lib/desk/http";
import { cleanCard, isTapAnswer, tapFits } from "@/lib/desk/jev";
import { clipAfter, desk, MAX_SAY_BYTES, putClip, SAY_WAIT_MS, seen, waitFor } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const MAX_TAP_BYTES = 256;

/** The text reply `id` with its card, if it is still kept and has one. */
function cardReply(id: number): { text: string; card: NonNullable<ReturnType<typeof cleanCard>> } | null {
  const reply = desk.replies.find((r) => r.id === id);
  if (!reply || reply.type !== "application/json") return null;
  try {
    const body = JSON.parse(new TextDecoder().decode(reply.bytes)) as { text?: unknown; card?: unknown };
    const card = cleanCard(body.card);
    return typeof body.text === "string" && card ? { text: body.text, card } : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  seen("phone");
  if ((request.headers.get("content-type") ?? "").startsWith("application/json")) {
    const body = await readBytes(request, MAX_TAP_BYTES, "application/json");
    if (body instanceof Response) return body;
    const refused = auth.refuseStore(); // removed on the PC, or a new session, while the body arrived
    if (refused) return refused; // nothing is queued
    let tap: { text?: unknown; replyId?: unknown; stops?: unknown } | null;
    try {
      tap = JSON.parse(new TextDecoder().decode(body)) as { text?: unknown; replyId?: unknown; stops?: unknown } | null;
    } catch {
      tap = null;
    }
    const text = tap?.text;
    const replyId = tap?.replyId;
    const stops = tap?.stops;
    if (text === "stop" && replyId === undefined && Number.isInteger(stops) && (stops as number) >= 1) {
      return json({ id: putClip(new TextEncoder().encode(JSON.stringify({ text, stops })), "application/json") });
    }
    if (!isTapAnswer(text) || !(Number.isInteger(replyId) && (replyId as number) >= 1)) {
      return fail(400, 'Send {"text":"confirm"|"no"|"stop"|"1".."9", "replyId": <the card\'s reply id>}.');
    }
    const asked = cardReply(replyId as number);
    if (!asked || !tapFits(asked.card, text)) return fail(409, "That question is no longer open.");
    return json({ id: putClip(new TextEncoder().encode(JSON.stringify({ text, expect: asked.text })), "application/json") });
  }
  const bytes = await readBytes(request, MAX_SAY_BYTES, "audio/");
  if (bytes instanceof Response) return bytes;
  const refused = auth.refuseStore(); // removed on the PC, or a new session, while the body arrived
  if (refused) return refused; // nothing is queued
  const type = (request.headers.get("content-type") ?? "audio/webm").split(";")[0].trim();
  return json({ id: putClip(bytes, type) });
}

export async function GET(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  const notPc = refuseUnlessThisMac(request, "Only the computer itself can read what a phone said.");
  if (notPc) return notPc;
  seen("host");
  const after = afterParam(request);
  const clip = await waitFor(desk.sayWaiters, () => clipAfter(after), SAY_WAIT_MS, "host", request.signal, auth.allowed, auth.device?.id ?? null);
  if (!auth.allowed()) return auth.gone(); // removed on the PC while waiting: refused at once
  if (!clip) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  return new Response(clip.bytes as BodyInit, { headers: { "content-type": clip.type, "x-id": String(clip.id), "x-at": String(clip.at), "cache-control": "no-store" } });
}
