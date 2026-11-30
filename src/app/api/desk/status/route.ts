// GET /api/desk/status -> {engine, hostOnline, phoneOnline, fps, lastFrameAt, lastSayAt, lastPlayedAt, lastReplyAt, screens, screen}
import { json, requireCode } from "@/lib/desk/http";
import { status } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request) {
  return requireCode(request) ?? json(status());
}
