// The phone hears VoiceOS answer (desk-lock.md "Extension 14:21"). Mirrors /api/desk/say, the other way round:
// POST /api/desk/reply (host, audio/* <= 3 MB, header x-say-id = the clip it answers) -> {id}
// Also POST application/json {text, card?} (<= 4 KB): a text reply (the jev engine); card (#29, optional) says how the
// phone shows it (a confirm, numbered choices, or done) and is kept only when valid; reminder (a time) marks a due
// reminder, which answers no clip; more marks a reply that is not the clip's last. It is stored as the JSON body itself, so
// the GET serves it with content-type application/json and the same x-id / x-say-id headers.
// GET  /api/desk/reply?after=<id> (phone) -> long-poll <= 25 s: 200 audio (original type) or JSON + x-id + x-say-id, or 204.
import { afterParam, fail, json, readBytes, refuseUnlessThisMac, requireAuth } from "@/lib/desk/http";
import { cleanCard } from "@/lib/desk/jev";
import { speechFor } from "@/lib/desk/kokoro";
import { desk, MAX_REPLY_TEXT_BYTES, MAX_SAY_BYTES, putReply, replyAfter, SAY_WAIT_MS, seen, waitFor } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The trimmed text of a {"text": "...", "card"?: ...} body and its card if valid, or null when it is not that. */
function textOf(body: Uint8Array): { text: string; card?: ReturnType<typeof cleanCard>; reminder?: number; more?: true } | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { text?: unknown; card?: unknown; reminder?: unknown; more?: unknown } | null;
    const text = parsed?.text;
    if (typeof text !== "string" || !text.trim()) return null;
    const card = cleanCard(parsed?.card);
    const reminder = parsed?.reminder;
    if (typeof reminder === "number" && Number.isFinite(reminder)) return { text: text.trim(), reminder };
    if (parsed?.more === true) return { text: text.trim(), more: true };
    return card ? { text: text.trim(), card } : { text: text.trim() };
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  const notPc = refuseUnlessThisMac(request, "Only the computer itself can answer the phone.");
  if (notPc) return notPc;
  seen("host");
  const rawSayId = request.headers.get("x-say-id");
  const sayId = rawSayId === null ? null : Number(rawSayId);
  if (sayId !== null && !(Number.isInteger(sayId) && sayId >= 1)) return fail(400, "x-say-id must be the id of the clip this answers.");
  if ((request.headers.get("content-type") ?? "").startsWith("application/json")) {
    const body = await readBytes(request, MAX_REPLY_TEXT_BYTES, "application/json");
    if (body instanceof Response) return body;
    const refused = auth.refuseStore(); // removed on the PC, or a new session, while the body arrived
    if (refused) return refused; // nothing is queued
    const reply = textOf(body);
    if (reply === null) return fail(400, 'Send {"text":"..."} with a non-empty text.');
    const text = reply.text;
    const id = putReply(new TextEncoder().encode(JSON.stringify(reply)), "application/json", sayId, Date.now(), reply.reminder !== undefined);
    // Start the friendly voice now, while the phone is still being told: GET /api/desk/speech then only waits for the rest.
    speechFor(text).catch(() => {});
    return json({ id });
  }
  const bytes = await readBytes(request, MAX_SAY_BYTES, "audio/");
  if (bytes instanceof Response) return bytes;
  const refused = auth.refuseStore(); // removed on the PC, or a new session, while the body arrived
  if (refused) return refused; // nothing is queued
  const type = (request.headers.get("content-type") ?? "audio/webm").split(";")[0].trim();
  return json({ id: putReply(bytes, type, sayId) });
}

export async function GET(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  seen("phone");
  const after = afterParam(request);
  const reply = await waitFor(desk.replyWaiters, () => replyAfter(after), SAY_WAIT_MS, "phone", request.signal, auth.allowed, auth.device?.id ?? null);
  if (!auth.allowed()) return auth.gone(); // removed on the PC while waiting: refused at once
  if (!reply) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  const headers: Record<string, string> = { "content-type": reply.type, "x-id": String(reply.id), "cache-control": "no-store" };
  if (reply.sayId !== null) headers["x-say-id"] = String(reply.sayId);
  return new Response(reply.bytes as BodyInit, { headers });
}
