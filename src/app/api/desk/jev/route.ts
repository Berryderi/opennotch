// The PC engine for Desk: jev-launcher's local bridge (internal notes).
// POST /api/desk/jev (host only, audio/wav <= 2 MB) -> jev's /v1/utterance status + JSON {heard, replies, ok}
// GET  /api/desk/jev (host only) -> jev's /v1/health, so the host page can show "jev connected".
// The bridge token is read from the bridge file on the server and sent only to 127.0.0.1: it never reaches the browser.
import { fail, fromThisMac, json, readBytes } from "@/lib/desk/http";
import { readBridge } from "@/lib/desk/jevBridge";
import type { Bridge } from "@/lib/desk/jevBridge";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_WAV_BYTES = 2 * 1024 * 1024;
const UTTERANCE_TIMEOUT_MS = 30_000; // jev stops collecting replies after 20 s; the rest is transcribing
const HEALTH_TIMEOUT_MS = 3_000;
const BRIDGE_OFF = "jev-launcher's bridge is off: turn on bridgeEnabled and restart jev.";
const NOT_HOST = "Only the PC itself can use jev (open http://localhost:3000/desk/host?engine=jev).";

/** Calls the bridge and relays its status and JSON. A missing bridge file or a refused connection is a 503. */
async function callBridge(path: string, init: { method: string; body?: Uint8Array; timeoutMs: number }): Promise<Response> {
  const bridge: Bridge | null = readBridge();
  if (!bridge) return fail(503, BRIDGE_OFF);
  const headers: Record<string, string> = { authorization: `Bearer ${bridge.token}` };
  if (init.body) headers["content-type"] = "audio/wav";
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
  if (!fromThisMac(request)) return fail(403, NOT_HOST);
  const body = await readBytes(request, MAX_WAV_BYTES, "audio/wav");
  if (body instanceof Response) return body;
  return callBridge("/v1/utterance", { method: "POST", body, timeoutMs: UTTERANCE_TIMEOUT_MS });
}

export async function GET(request: Request) {
  if (!fromThisMac(request)) return fail(403, NOT_HOST);
  return callBridge("/v1/health", { method: "GET", timeoutMs: HEALTH_TIMEOUT_MS });
}
