// POST /api/desk/session[?engine=jev] -> {code}. Only from the Mac itself; a new session replaces the old one.
import { fail, fromThisMac, json } from "@/lib/desk/http";
import { newSession, seen } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(request: Request) {
  if (!fromThisMac(request)) return fail(403, "Start a session on the Mac itself (open http://localhost:3000/desk/host).");
  const code = newSession(new URL(request.url).searchParams.get("engine") === "jev" ? "jev" : "mac");
  seen("host");
  return json({ code });
}
