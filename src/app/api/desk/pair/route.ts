// POST /api/desk/pair (phone, header x-desk-code, optional JSON {name}) -> {device: {id, name}, pcName} + the device cookie.
// Trades the 6-digit code for a pairing that survives restarts (docs/notes/10-stay-paired-design.md). It is a code
// check, so the lockout applies unchanged. A code pairs one phone: the PC then shows a new one. The pairing belongs to
// the Tailscale account that made it. 409 at MAX_DEVICES. The token is only in the Set-Cookie, never in the body.
import { deviceCookie, fail, json, pcName, readBytes, requireCode, tailscaleLogin } from "@/lib/desk/http";
import { deviceName, deviceRegistry, MAX_DEVICES } from "@/lib/desk/devices";
import { rotatePairCode } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 512;

export async function POST(request: Request) {
  const denied = requireCode(request, true);
  if (denied) return denied;
  let given: unknown;
  if (request.headers.has("content-type") && request.headers.get("content-length") !== "0" && request.body) {
    const body = await readBytes(request, MAX_BODY_BYTES, "application/json");
    if (body instanceof Response) return body;
    try {
      given = (JSON.parse(new TextDecoder().decode(body)) as { name?: unknown } | null)?.name;
    } catch {
      return fail(400, 'Send {"name": "..."} or nothing.');
    }
  }
  // The body took time to arrive: the code must still be the current one (a new session, or a lockout, may have
  // started meanwhile) before a token is minted. The registry checks the 10-phone limit at the moment it mints.
  const stale = requireCode(request, true);
  if (stale) return stale;
  const paired = deviceRegistry().pair(deviceName(given, request.headers.get("user-agent")), tailscaleLogin(request));
  if (paired === "full") return fail(409, `Remove a phone on your PC first (at most ${MAX_DEVICES} phones).`);
  if (paired === "unsaved") return fail(500, "Couldn't save the pairing on this computer, so the phone wasn't paired. Try again.");
  rotatePairCode();
  const res = json({ device: { id: paired.device.id, name: paired.device.name }, pcName: pcName() });
  res.headers.append("set-cookie", deviceCookie(paired.token));
  return res;
}
