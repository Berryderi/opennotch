// The PC engine for Desk: jev-launcher's local bridge (internal notes).
// POST /api/desk/jev (host only, audio/wav <= 2 MB) -> jev's /v1/utterance status + JSON {heard, replies, ok}
// POST /api/desk/jev (host only, application/json {text, expect} <= 16 KB) -> jev's /v1/text: a tapped answer from the
// phone (#29); expect = the exact question on the card, which jev checks is still the open one before it acts.
// GET  /api/desk/jev (host only) -> jev's /v1/health, so the host page can show "jev connected".
// GET  /api/desk/jev?late=<id> (host only) -> jev's /v1/late/<id>: the rest of an answer that took too long to hold.
// "?early=1" on either POST: the host page has a command running; jev then only checks this one for "stop".
// The bridge token is read from the bridge file on the server and sent only to 127.0.0.1: it never reaches the browser.
import { fail, json, readBytes, refuseUnlessThisMac } from "@/lib/desk/http";
import { isTapAnswer, MAX_EXPECT_CHARS } from "@/lib/desk/jev";
import { readBridge } from "@/lib/desk/jevBridge";
import type { Bridge } from "@/lib/desk/jevBridge";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_WAV_BYTES = 2 * 1024 * 1024;
const MAX_TAP_BYTES = 16 * 1024; // the question it answers (<= 4000 chars, JSON-escaped) plus the word
const UTTERANCE_TIMEOUT_MS = 30_000; // jev stops collecting replies after 20 s; the rest is transcribing
const HEALTH_TIMEOUT_MS = 3_000;
const LATE_ID = /^[0-9a-f]{32}$/; // the whole of what goes into the bridge's path
const BRIDGE_OFF = "Jev isn't running on the PC: restart the OpenNotch app.";
const NOT_HOST = "Only the PC itself can use jev (open http://localhost:3000/desk/host?engine=jev).";

/** Calls the bridge and relays its status and JSON. A missing bridge file or a refused connection is a 503. */
async function callBridge(path: string, init: { method: string; body?: Uint8Array; type?: string; timeoutMs: number }): Promise<Response> {
  const bridge: Bridge | null = readBridge();
  if (!bridge) return fail(503, BRIDGE_OFF);
  const headers: Record<string, string> = { authorization: `Bearer ${bridge.token}` };
  if (init.body) headers["content-type"] = init.type ?? "audio/wav";
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${bridge.port}${path}`, {
      method: init.method,
      headers,
      body: init.body as BodyInit | undefined,
      signal: AbortSignal.timeout(init.timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    console.warn(JSON.stringify({ event: "desk.jev_unreachable", timedOut }));
    return timedOut ? fail(504, "jev took too long to answer.") : fail(503, BRIDGE_OFF);
  }
  const text = await res.text();
  try {
    return json(JSON.parse(text), res.status);
  } catch {
    return fail(res.ok ? 502 : res.status, "jev sent something that is not JSON.");
  }
}

export async function POST(request: Request) {
  const refused = refuseUnlessThisMac(request, NOT_HOST);
  if (refused) return refused;
  const early = new URL(request.url).searchParams.get("early") === "1" ? "?early=1" : "";
  if ((request.headers.get("content-type") ?? "").startsWith("application/json")) {
    const tap = await readBytes(request, MAX_TAP_BYTES, "application/json");
    if (tap instanceof Response) return tap;
    let parsed: { text?: unknown; expect?: unknown } | null;
    try {
      parsed = JSON.parse(new TextDecoder().decode(tap)) as { text?: unknown; expect?: unknown } | null;
    } catch {
      parsed = null;
    }
    const text = parsed?.text;
    const expect = parsed?.expect;
    if (!isTapAnswer(text) || typeof expect !== "string" || !expect.trim() || expect.length > MAX_EXPECT_CHARS) {
      return fail(400, 'Send {"text":"confirm"|"no"|"stop"|"1".."9", "expect":"<the question it answers>"}.');
    }
    const body = new TextEncoder().encode(JSON.stringify({ text, expect }));
    return callBridge(`/v1/text${early}`, { method: "POST", body, type: "application/json", timeoutMs: UTTERANCE_TIMEOUT_MS });
  }
  const body = await readBytes(request, MAX_WAV_BYTES, "audio/wav");
  if (body instanceof Response) return body;
  return callBridge(`/v1/utterance${early}`, { method: "POST", body, timeoutMs: UTTERANCE_TIMEOUT_MS });
}

export async function GET(request: Request) {
  const refused = refuseUnlessThisMac(request, NOT_HOST);
  if (refused) return refused;
  const late = new URL(request.url).searchParams.get("late");
  if (late === null) return callBridge("/v1/health", { method: "GET", timeoutMs: HEALTH_TIMEOUT_MS });
  if (!LATE_ID.test(late)) return fail(404, "nothing");
  return callBridge(`/v1/late/${late}`, { method: "GET", timeoutMs: UTTERANCE_TIMEOUT_MS });
}
