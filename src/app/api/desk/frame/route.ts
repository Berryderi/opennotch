// POST /api/desk/frame (host, image/jpeg <= 600 KB) -> {seq}
// GET  /api/desk/frame?after=<seq> (phone) -> long-poll <= 5 s: 200 image/jpeg + x-seq, or 204.
import { afterParam, json, readBytes, refuseUnlessThisMac, requireAuth } from "@/lib/desk/http";
import { desk, FRAME_WAIT_MS, frameAfter, MAX_FRAME_BYTES, putFrame, seen, waitFor } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  const notPc = refuseUnlessThisMac(request, "Only the computer itself can send its screen.");
  if (notPc) return notPc;
  seen("host");
  const bytes = await readBytes(request, MAX_FRAME_BYTES, "image/jpeg");
  if (bytes instanceof Response) return bytes;
  const refused = auth.refuseStore(); // removed on the PC, or a new session, while the body arrived
  if (refused) return refused; // nothing is queued
  return json({ seq: putFrame(bytes) });
}

export async function GET(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  seen("phone");
  const requested = afterParam(request);
  // A desktop may have paused just after its last upload. Snapshot once so the next upload wakes this poll.
  const after = requested === 0 && desk.screens.length ? desk.frame?.seq ?? 0 : requested;
  const frame = await waitFor(desk.frameWaiters, () => frameAfter(after), FRAME_WAIT_MS, "phone", request.signal, auth.allowed, auth.device?.id ?? null);
  if (!auth.allowed()) return auth.gone(); // removed on the PC while waiting: refused at once
  if (!frame) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  return new Response(frame.bytes as BodyInit, { headers: { "content-type": "image/jpeg", "x-seq": String(frame.seq), "cache-control": "no-store" } });
}
