// POST /api/desk/screen (phone, needs the code) {index} -> {screen}: show that monitor. The host sees the choice in
// GET /api/desk/status and switches what it streams. 400 when there's no such monitor (or only one, from a browser).
import { fail, json, readBytes, requireAuth } from "@/lib/desk/http";
import { screenIndex } from "@/lib/desk/screens";
import { desk, seen, setScreen } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 256;

export async function POST(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  seen("phone");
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
  const index = screenIndex(parsed, desk.screens.length);
  if (index === null) return fail(400, `Pick a monitor from 0 to ${Math.max(0, desk.screens.length - 1)}.`);
  setScreen(index);
  return json({ screen: desk.screen });
}
