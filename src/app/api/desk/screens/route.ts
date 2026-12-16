// POST /api/desk/screens (host, the computer itself, needs the code) {screens: [{label, width, height}, ...]} -> {screens, screen}
// The desktop app's monitors, left to right. The phone shows one at a time (GET /api/desk/status: screens, screen).
import { fail, json, readBytes, refuseUnlessThisMac, requireAuth } from "@/lib/desk/http";
import { cleanScreens } from "@/lib/desk/screens";
import { desk, seen, setScreens } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 4 * 1024;

export async function POST(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  const notPc = refuseUnlessThisMac(request, "Only the computer itself can say which monitors it has.");
  if (notPc) return notPc;
  seen("host");
  const body = await readBytes(request, MAX_BODY_BYTES, "application/json");
  if (body instanceof Response) return body;
  const refused = auth.refuseStore(); // removed on the PC, or a new session, while the body arrived
  if (refused) return refused; // nothing is queued
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    /* refused below */
  }
  const screens = cleanScreens(parsed);
  if (!screens) return fail(400, "Send {screens: [{label, width, height}, ...]} with 1 to 8 monitors.");
  setScreens(screens);
  return json({ screens: desk.screens, screen: desk.screen });
}
