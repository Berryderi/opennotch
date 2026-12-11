// GET /api/desk/speech?id=<reply id> (phone, needs the code) -> 200 audio/wav: that text reply in the friendly voice
// (Kokoro on this computer, src/lib/desk/kokoro.ts). 404: no text reply with that id. 503: no voice here, so the phone
// speaks with its own. Only texts the host posted can be spoken: a phone can't make the computer read anything else.
import { fail, requireAuth } from "@/lib/desk/http";
import { speechFor } from "@/lib/desk/kokoro";
import { desk, seen } from "@/lib/desk/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The text of the text reply `id`, or null. */
function replyText(id: number): string | null {
  const reply = desk.replies.find((r) => r.id === id);
  if (!reply || reply.type !== "application/json") return null;
  try {
    const text = (JSON.parse(new TextDecoder().decode(reply.bytes)) as { text?: unknown }).text;
    return typeof text === "string" && text.trim() ? text : null;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const auth = requireAuth(request);
  if (auth instanceof Response) return auth;
  seen("phone");
  const id = Number(new URL(request.url).searchParams.get("id"));
  const text = Number.isInteger(id) && id >= 1 ? replyText(id) : null;
  if (text === null) return fail(404, "No text reply with that id.");
  let wav: Uint8Array | null;
  try {
    wav = await speechFor(text);
  } catch (error) {
    console.warn(JSON.stringify({ event: "desk.voice_failed", error: error instanceof Error ? error.message : String(error) }));
    wav = null;
  }
  if (!auth.allowed()) return auth.gone(); // access lost while the voice was being made
  if (!wav) return fail(503, "No voice on this computer: the phone uses its own.");
  return new Response(wav as BodyInit, { headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
}
