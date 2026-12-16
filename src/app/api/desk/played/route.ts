// POST /api/desk/played {id} (host, after playback) -> {ok}
// Also tells the hub (fire-and-forget) so VoiceOS shows a "Command from your phone" toast.
import { fail, json, refuseUnlessThisMac, requireAuth } from "@/lib/desk/http";
import { markPlayed, seen } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HUB_NOTIFY_TIMEOUT_MS = 1_500;

/** Server to server, so no Origin header (the hub refuses browser origins). Never blocks or fails the reply. */
function notifyHub() {
  const hub = (process.env.HUB_BACKEND_URL || "http://localhost:4100").replace(/\/$/, "");
  fetch(`${hub}/api/voiceos/heard`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tool: "desk", said: "phone clip" }),
    signal: AbortSignal.timeout(HUB_NOTIFY_TIMEOUT_MS),
  })
    .then((res) => {
      if (!res.ok) console.warn(JSON.stringify({ event: "desk.hub_notify_failed", status: res.status }));
    })
    .catch((error: unknown) => console.warn(JSON.stringify({ event: "desk.hub_notify_failed", error: error instanceof Error ? error.message : String(error) })));
}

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
  notifyHub();
  return json({ ok: true });
}
