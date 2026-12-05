// Shared request checks for the /api/desk/* route handlers.
import { createHash, timingSafeEqual } from "node:crypto";
import { DESK_CODE_HEADER } from "./client";
import { checkCode } from "./store";

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
export const fail = (status: number, error: string) => json({ error }, status);

/** null when the pairing code (header x-desk-code or ?code=) is right; otherwise the 401/429 to return. */
export function requireCode(request: Request): Response | null {
  const given = request.headers.get(DESK_CODE_HEADER) ?? new URL(request.url).searchParams.get("code");
  const result = checkCode(given, Date.now(), fromThisMac(request) ? "app" : isLocal(request) ? "pc" : "away");
  if (result === "locked") return fail(429, "Too many wrong codes. Wait a minute.");
  return result === "ok" ? null : fail(401, "Wrong or expired pairing code.");
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const LOOPBACK_IPS = new Set(["::1", "127.0.0.1", "::ffff:127.0.0.1"]);
/**
 * The Mac itself: Host is localhost/127.0.0.1, there is no `tailscale-user-login` header, and x-forwarded-for is
 * exactly one loopback address. Why not "no x-forwarded-for at all": Next 16 sets it on EVERY request to the
 * socket address (::1 for a plain localhost request), but keeps a value a proxy already set. So a request through
 * `tailscale serve` carries the tailnet client's 100.x address (and the login header) and is refused, while the
 * Mac's own browser shows ::1. (The Host check alone can be spoofed.)
 */
export function fromThisMac(request: Request): boolean {
  return hasHostKey(request) && isLocal(request);
}

function isLocal(request: Request): boolean {
  const host = (request.headers.get("host") ?? "").replace(/:\d+$/, "").toLowerCase();
  const xff = (request.headers.get("x-forwarded-for") ?? "").trim();
  return LOOPBACK_HOSTS.has(host) && !request.headers.has("tailscale-user-login") && (xff === "" || LOOPBACK_IPS.has(xff)) && !crossSite(request);
}

/**
 * The desktop app makes a new random key at each start, gives it to this server (OPENNOTCH_HOST_KEY) and adds it to its
 * own window's requests (desktop/main.cjs). So another program or Windows account on the PC can't start a session or
 * command Jev: being on this computer is not enough. Without the variable (npm run demo, a plain browser): not checked.
 */
const HOST_KEY_HEADER = "x-opennotch-host";
function hasHostKey(request: Request): boolean {
  const want = process.env.OPENNOTCH_HOST_KEY;
  if (!want) return true;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(request.headers.get(HOST_KEY_HEADER) ?? ""), digest(want));
}

/** A page from another site in the Mac's browser could POST here (a simple request needs no preflight) and reset
 *  the session under the phone. Browsers send Origin on POST and Sec-Fetch-Site: refuse anything not same-origin. */
function crossSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false; // curl / server-to-server: no browser involved
  try {
    return new URL(origin).host !== request.headers.get("host");
  } catch {
    return true;
  }
}

/** The body as bytes, or a 413/415/400 Response. Counts bytes while reading and stops at the limit, so an oversized
 *  upload is never buffered whole (content-length is checked first, but it can be absent or wrong). */
export async function readBytes(request: Request, max: number, typePrefix: string): Promise<Uint8Array | Response> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith(typePrefix)) return fail(415, `Send ${typePrefix}* (got "${type || "nothing"}").`);
  const tooBig = () => fail(413, `Too big: the limit is ${Math.round(max / 1024)} KB.`);
  if (Number(request.headers.get("content-length") ?? 0) > max) return tooBig();
  if (!request.body) return fail(400, "The body is empty.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return tooBig();
    }
    chunks.push(value);
  }
  if (!size) return fail(400, "The body is empty.");
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return bytes;
}

/** ?after=<n> as a whole number >= 0 (default 0). */
export const afterParam = (request: Request) => {
  const n = Number(new URL(request.url).searchParams.get("after") ?? 0);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
};
