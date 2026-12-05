// GET /api/desk/config -> {phoneUrl}: the tailnet HTTPS address of /desk for the host page's link/QR (no code).
// With x-opennotch-prove: <64 hex> and OPENNOTCH_HOST_KEY set, also {proof}: the desktop app's check that this is the
// server it started, before it loads the page where the Claude key is pasted. The key itself is never sent.
import { createHmac } from "node:crypto";
import { json } from "@/lib/desk/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request) {
  const phoneUrl = process.env.DESK_PHONE_URL || null;
  const key = process.env.OPENNOTCH_HOST_KEY;
  const nonce = request.headers.get("x-opennotch-prove") ?? "";
  if (!key || !/^[0-9a-f]{64}$/.test(nonce)) return json({ phoneUrl });
  return json({ phoneUrl, proof: createHmac("sha256", key).update(nonce).digest("hex") });
}
