// GET /api/desk/config -> {phoneUrl}: the tailnet HTTPS address of /desk for the host page's link/QR (no code).
import { json } from "@/lib/desk/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET() {
  return json({ phoneUrl: process.env.DESK_PHONE_URL || null });
}
