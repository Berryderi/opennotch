// POST /api/desk/played {id} (host, after playback) -> {ok}
import { fail, json, refuseUnlessThisMac, requireAuth } from "@/lib/desk/http";
import { markPlayed, seen } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  const notPc = refuseUnlessThisMac(request, "Only the computer itself can say a clip was played.");
  if (notPc) return notPc;
  seen("host");
  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  const refused = auth.refuseStore(); // removed on the PC, or a new session, while the body arrived
  if (refused) return refused; // nothing is queued
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id < 1) return fail(400, "Send {id}: the clip that finished playing.");
  if (!markPlayed(id)) return fail(404, "That clip is gone (only the last 10 are kept).");
  return json({ ok: true });
}
