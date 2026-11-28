// POST /api/desk/frame (host, image/jpeg <= 600 KB) -> {seq}
// GET  /api/desk/frame?after=<seq> (phone) -> long-poll <= 5 s: 200 image/jpeg + x-seq, or 204.
import { afterParam, json, readBytes, requireCode } from "@/lib/desk/http";
import { desk, FRAME_WAIT_MS, frameAfter, MAX_FRAME_BYTES, putFrame, seen, waitFor } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const denied = requireCode(request);
  if (denied) return denied;
  seen("host");
  const bytes = await readBytes(request, MAX_FRAME_BYTES, "image/jpeg");
  if (bytes instanceof Response) return bytes;
  return json({ seq: putFrame(bytes) });
}

export async function GET(request: Request) {
  const denied = requireCode(request);
  if (denied) return denied;
  seen("phone");
  const after = afterParam(request);
  const frame = await waitFor(desk.frameWaiters, () => frameAfter(after), FRAME_WAIT_MS, "phone", request.signal);
  if (!frame) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  return new Response(frame.bytes as BodyInit, { headers: { "content-type": "image/jpeg", "x-seq": String(frame.seq), "cache-control": "no-store" } });
}
