// The phone hears VoiceOS answer (desk-lock.md "Extension 14:21"). Mirrors /api/desk/say, the other way round:
// POST /api/desk/reply (host, audio/* <= 3 MB, header x-say-id = the clip it answers) -> {id}
// GET  /api/desk/reply?after=<id> (phone) -> long-poll <= 25 s: 200 audio (original type) + x-id + x-say-id, or 204.
import { afterParam, fail, json, readBytes, requireCode } from "@/lib/desk/http";
import { desk, MAX_SAY_BYTES, putReply, replyAfter, SAY_WAIT_MS, seen, waitFor } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const denied = requireCode(request);
  if (denied) return denied;
  seen("host");
  const rawSayId = request.headers.get("x-say-id");
  const sayId = rawSayId === null ? null : Number(rawSayId);
  if (sayId !== null && !(Number.isInteger(sayId) && sayId >= 1)) return fail(400, "x-say-id must be the id of the clip this answers.");
  const bytes = await readBytes(request, MAX_SAY_BYTES, "audio/");
  if (bytes instanceof Response) return bytes;
  const type = (request.headers.get("content-type") ?? "audio/webm").split(";")[0].trim();
  return json({ id: putReply(bytes, type, sayId) });
}

export async function GET(request: Request) {
  const denied = requireCode(request);
  if (denied) return denied;
  seen("phone");
  const after = afterParam(request);
  const reply = await waitFor(desk.replyWaiters, () => replyAfter(after), SAY_WAIT_MS, "phone", request.signal);
  if (!reply) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  const headers: Record<string, string> = { "content-type": reply.type, "x-id": String(reply.id), "cache-control": "no-store" };
  if (reply.sayId !== null) headers["x-say-id"] = String(reply.sayId);
  return new Response(reply.bytes as BodyInit, { headers });
}
