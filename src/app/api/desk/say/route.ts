// POST /api/desk/say (phone, audio/* <= 3 MB) -> {id}
// GET  /api/desk/say?after=<id> (host) -> long-poll <= 25 s: 200 audio (original type) + x-id, or 204.
import { afterParam, json, readBytes, requireCode } from "@/lib/desk/http";
import { clipAfter, desk, MAX_SAY_BYTES, putClip, SAY_WAIT_MS, seen, waitFor } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const denied = requireCode(request);
  if (denied) return denied;
  seen("phone");
  const bytes = await readBytes(request, MAX_SAY_BYTES, "audio/");
  if (bytes instanceof Response) return bytes;
  const type = (request.headers.get("content-type") ?? "audio/webm").split(";")[0].trim();
  return json({ id: putClip(bytes, type) });
}

export async function GET(request: Request) {
  const denied = requireCode(request);
  if (denied) return denied;
  seen("host");
  const after = afterParam(request);
  const clip = await waitFor(desk.sayWaiters, () => clipAfter(after), SAY_WAIT_MS, "host", request.signal);
  if (!clip) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  return new Response(clip.bytes as BodyInit, { headers: { "content-type": clip.type, "x-id": String(clip.id), "x-at": String(clip.at), "cache-control": "no-store" } });
}
