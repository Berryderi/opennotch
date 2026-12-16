// Shared request checks for the /api/desk/* route handlers.
import { createHash, timingSafeEqual } from "node:crypto";
import { hostname } from "node:os";
import { DESK_CODE_HEADER, DEVICE_HEADER } from "./client";
import { DEVICE_COOKIE, DEVICE_IDLE_EXPIRY_MS, deviceRegistry } from "./devices";
import { checkCode, checkDevice, codeMatches, desk, type CodeFrom } from "./store";

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
export const fail = (status: number, error: string) => json({ error }, status);

const WRONG_CODE = "Wrong or expired pairing code.";
const givenCode = (request: Request) => request.headers.get(DESK_CODE_HEADER) ?? new URL(request.url).searchParams.get("code");
/** The account `tailscale serve` says is asking (it drops any value a client sends), or null: tagged device, or no serve. */
export const tailscaleLogin = (request: Request) => request.headers.get("tailscale-user-login");

/** null when the pairing code (header x-desk-code or ?code=) is right; otherwise the 401/429 to return.
 *  `pairing`: only the code the PC shows now will do (see codeMatches in ./store). */
export function requireCode(request: Request, pairing = false): Response | null {
  const result = checkCode(givenCode(request), Date.now(), codeSource(request), pairing);
  if (result === "locked") return fail(429, "Too many wrong codes. Wait a minute.");
  return result === "ok" ? null : fail(401, WRONG_CODE);
}

/** Who made an allowed request: the code holder, or a paired phone (its cookie). */
export type Auth = {
  device: { id: string; name: string } | null;
  /** Still allowed? false once the phone is removed or the code used up (long-polls ask this when they end). */
  allowed: () => boolean;
  /** The 401 for access lost while the request was waiting. */
  gone: () => Response;
  /** Ask after reading an upload: the response that refuses to store it (access lost, or the session changed), or null. */
  refuseStore: () => Response | null;
  /** Set-Cookie to re-send (at most once a day, from GET /api/desk/status), or null. */
  refreshCookie: string | null;
};
/** An upload belongs to the session it started in. 410, not 401: the sender is still paired and just sends again. */
function storeCheck(allowed: () => boolean, gone: () => Response): () => Response | null {
  const session = desk.code;
  return () => (!allowed() ? gone() : desk.code !== session ? fail(410, "The PC started a new session. Send it again.") : null);
}

/** A code holder. It loses access when its code is used up; a new session ends its waits by itself (204). */
function codeAuth(request: Request): Auth {
  const code = givenCode(request);
  const from = codeSource(request);
  const session = desk.code;
  const allowed = () => desk.code !== session || codeMatches(code, from);
  const gone = () => fail(401, WRONG_CODE);
  return { device: null, allowed, gone, refuseStore: storeCheck(allowed, gone), refreshCookie: null };
}

/**
 * null when the request may go on, else the 401/403/429 to return. Allowed when EITHER
 * - the pairing code (header x-desk-code or ?code=) is right (unchanged: the PC page and the test scripts use it), OR
 * - the device cookie is valid AND the request has `x-opennotch-device: 1` AND it comes from our own page
 *   (Sec-Fetch-Site same-origin or absent): the CSRF guard of design doc section 4. Tokens are never read from a URL.
 */
export function requireAuth(request: Request): Auth | Response {
  if (givenCode(request) !== null || !request.headers.has(DEVICE_HEADER)) return requireCode(request) ?? codeAuth(request);
  if (request.headers.get(DEVICE_HEADER) !== "1" || !ownPage(request)) return fail(403, "Only the OpenNotch page itself can use this phone's pairing.");
  const token = readCookie(request, DEVICE_COOKIE);
  // No cookie: a phone that never paired (or cleared its data). Not a guess, so it never counts toward the lockout.
  if (!token) return deviceRefused("unknown", false);
  const result = checkDevice(token, Date.now(), codeSource(request), tailscaleLogin(request));
  if (result.result === "locked") return fail(429, "Too many wrong codes. Wait a minute.");
  if (result.result === "gone") return deviceRefused(result.reason, true);
  if (result.result === "bad") return deviceRefused("unknown", !result.keepCookie);
  const { id } = result.device;
  const allowed = () => deviceRegistry().isActive(id);
  const gone = () => deviceRefused("removed", true);
  return {
    device: result.device,
    allowed,
    gone,
    refuseStore: storeCheck(allowed, gone),
    refreshCookie: result.refreshCookie ? deviceCookie(token) : null,
  };
}

const REFUSED: Record<"removed" | "expired" | "unknown", string> = {
  removed: "This phone was removed on your PC. Enter a new code to pair again.",
  expired: "This pairing expired (90 days unused). Enter a new code to pair again.",
  unknown: "This phone isn't paired. Enter the code on your PC.",
};
/** 401 {error, reason}; `clear`: also clear the cookie, so a removed phone stops sending it. */
export function deviceRefused(reason: "removed" | "expired" | "unknown", clear: boolean): Response {
  const res = json({ error: REFUSED[reason], reason }, 401);
  if (clear) res.headers.append("set-cookie", clearDeviceCookie());
  return res;
}

/** The cookie flags of design doc section 3: host-only (__Host-), HTTPS only, invisible to scripts, never cross-site. */
const COOKIE_FLAGS = "Path=/; Secure; HttpOnly; SameSite=Strict";
export const deviceCookie = (token: string) => `${DEVICE_COOKIE}=${token}; ${COOKIE_FLAGS}; Max-Age=${Math.floor(DEVICE_IDLE_EXPIRY_MS / 1000)}`;
export const clearDeviceCookie = () => `${DEVICE_COOKIE}=; ${COOKIE_FLAGS}; Max-Age=0`;

/** One cookie's value from the Cookie header (parsed by hand: no cookie library), or null. */
export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim() || null;
  }
  return null;
}

/**
 * A cookie request must come from our own page. Sec-Fetch-Site (set by the browser, can't be faked by a page) must be
 * same-origin when present. Browsers too old to send it: an Origin, when sent, must match the Host (or the
 * X-Forwarded-Host a proxy set). The custom header already forces a CORS preflight that this server never answers.
 */
function ownPage(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const host = new URL(origin).host;
    return host === request.headers.get("host") || host === request.headers.get("x-forwarded-host");
  } catch {
    return false;
  }
}

/** This computer's name for the phone ("Connected to <PC name>"). */
export const pcName = () => hostname().split(".")[0] || "your computer";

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

const PC_SIDE_OFF = "The PC side only works inside the OpenNotch app (npm run app).";
/** For a PC-only route: null when the request is from the PC, else the 403 (`message`, or why nothing can be the PC here). */
export function refuseUnlessThisMac(request: Request, message: string): Response | null {
  if (fromThisMac(request)) return null;
  return fail(403, !process.env.OPENNOTCH_HOST_KEY && !devNoHostKey() ? PC_SIDE_OFF : message);
}

/** Developer opt-in for running the PC side outside the app. Only looked at when no host key is set. */
const devNoHostKey = () => process.env.OPENNOTCH_DEV_NO_HOST_KEY === "1";

/** Where a code or token came from, for the lockout (see CodeFrom in ./store). */
export const codeSource = (request: Request): CodeFrom => (fromThisMac(request) ? "app" : isLocal(request) ? "pc" : "away");

function isLocal(request: Request): boolean {
  const host = (request.headers.get("host") ?? "").replace(/:\d+$/, "").toLowerCase();
  const xff = (request.headers.get("x-forwarded-for") ?? "").trim();
  return LOOPBACK_HOSTS.has(host) && !request.headers.has("tailscale-user-login") && (xff === "" || LOOPBACK_IPS.has(xff)) && !crossSite(request);
}

/**
 * The desktop app makes a new random key at each start, gives it to this server (OPENNOTCH_HOST_KEY) and adds it to its
 * own window's requests (desktop/main.cjs). So another program or Windows account on the PC can't start a session or
 * command Jev: being on this computer is not enough. Without the variable (npm start, npm run demo, npm run dev) nobody
 * is the PC, unless a developer set OPENNOTCH_DEV_NO_HOST_KEY=1.
 */
const HOST_KEY_HEADER = "x-opennotch-host";
function hasHostKey(request: Request): boolean {
  const want = process.env.OPENNOTCH_HOST_KEY;
  if (!want) return devNoHostKey();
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
