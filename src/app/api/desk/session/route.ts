// POST /api/desk/session[?engine=jev] -> {code}. Only from the Mac itself; a new session replaces the old one.
import { json, refuseUnlessThisMac } from "@/lib/desk/http";
import { JEV_WORKING_TEXT } from "@/lib/desk/jev";
import { speechFor } from "@/lib/desk/kokoro";
import { newSession, seen } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(request: Request) {
  const refused = refuseUnlessThisMac(request, "Start a session from the OpenNotch app window on the PC.");
  if (refused) return refused;
  const engine = new URL(request.url).searchParams.get("engine") === "jev" ? "jev" : "mac";
  const code = newSession(engine);
  // Load the voice and make "Working on it…" before the first clip, so the phone's first answer isn't kept waiting.
  if (engine === "jev") speechFor(JEV_WORKING_TEXT).catch(() => {});
  seen("host");
  return json({ code });
}
