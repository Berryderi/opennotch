// GET /api/desk/status -> {engine, hostOnline, phoneOnline, fps, lastFrameAt, lastSayAt, lastPlayedAt, lastReplyAt, screens, screen, pcName}
// plus {device: {id, name}} for a paired phone. A paired phone's cookie is re-sent here at most once a day (sliding expiry).
// Only the PC itself also gets {pairCode}: the code to show now (it changes after every pairing).
import { fromThisMac, json, pcName, requireAuth } from "@/lib/desk/http";
import { deviceRegistry } from "@/lib/desk/devices";
import { desk, status } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  const mine = !auth.device && fromThisMac(request);
  const res = json({ ...status(), pcName: pcName(), ...(auth.device ? { device: auth.device } : {}), ...(mine ? { pairCode: desk.pairCode } : {}) });
  if (auth.refreshCookie && auth.device) {
    res.headers.append("set-cookie", auth.refreshCookie);
    deviceRegistry().cookieSent(auth.device.id); // the daily refresh counts only once the cookie really goes out
  }
  return res;
}
