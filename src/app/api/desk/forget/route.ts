// POST /api/desk/forget (a paired phone, its cookie + x-opennotch-device) -> {ok} and the cookie cleared.
// "Forget this PC" on the phone: the same as Remove on the PC, for itself.
import { clearDeviceCookie, fail, json, requireAuth } from "@/lib/desk/http";
import { deviceRegistry } from "@/lib/desk/devices";
import { wakeEveryone } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  if (!auth.device) return fail(400, "Only a paired phone can forget its own pairing.");
  const removed = deviceRegistry().remove(auth.device.id);
  wakeEveryone();
  // Not saved: refused from now on, but a restart could bring it back. Say so (the cookie is cleared either way).
  const res = removed && !removed.saved ? fail(500, "Forgotten for now, but the PC couldn't save it: remove this phone on the PC too.") : json({ ok: true });
  res.headers.append("set-cookie", clearDeviceCookie());
  return res;
}
