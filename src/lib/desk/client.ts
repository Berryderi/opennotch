// Desk (VoiceOS from your phone): typed browser helpers for the /api/desk/* contract in
// notes/briefs/desk-lock.md. The host page (/desk/host, on the Mac) and the phone page (/desk) both import these.
// Every call except createSession() needs the 6-digit pairing code; a wrong or expired code throws DeskError(401).

export const DESK_CODE_HEADER = "x-desk-code";

export type DeskStatus = {
  hostOnline: boolean; phoneOnline: boolean; fps: number;
  lastFrameAt: number | null; lastSayAt: number | null; lastPlayedAt: number | null; lastReplyAt: number | null; // epoch ms
};
export type DeskFrame = { seq: number; blob: Blob };
export type DeskClip = { id: number; blob: Blob; type: string; at?: number | null }; // at = when the phone sent it (server clock)
/** VoiceOS's spoken answer recorded on the Mac; sayId = the phone clip it answers (null if unknown). */
export type DeskReply = DeskClip & { sayId: number | null };

/** status 401 = wrong/expired code (go back to pairing), 403 = not from the Mac, 413 = too big. */
export class DeskError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "DeskError";
  }
}

async function call(path: string, code: string | null, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (code) headers.set(DESK_CODE_HEADER, code);
  const res = await fetch(path, { ...init, headers, cache: "no-store" });
  if (!res.ok && res.status !== 204) {
    const text = await res.text().catch(() => "");
    let message = text;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {}
    throw new DeskError(res.status, message || `Desk request failed (${res.status})`);
  }
  return res;
}

/** Mac only (the server refuses other hosts): starts a new session and returns its pairing code. */
export async function createSession(): Promise<{ code: string }> {
  return (await call("/api/desk/session", null, { method: "POST" })).json();
}

/** Host: upload one JPEG frame (<= 600 KB). */
export async function postFrame(code: string, jpeg: Blob): Promise<{ seq: number }> {
  return (await call("/api/desk/frame", code, { method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg })).json();
}

/** Phone: the next frame newer than `after` (long-poll, up to 5 s). null = no new frame yet: call again. */
export async function nextFrame(code: string, after: number, signal?: AbortSignal): Promise<DeskFrame | null> {
  const res = await call(`/api/desk/frame?after=${after}`, code, { signal });
  if (res.status === 204) return null;
  return { seq: Number(res.headers.get("x-seq")), blob: await res.blob() };
}

/** Phone: send one recorded voice clip (audio/*, <= 3 MB). */
export async function postSay(code: string, audio: Blob): Promise<{ id: number }> {
  return (await call("/api/desk/say", code, { method: "POST", headers: { "content-type": audio.type || "audio/webm" }, body: audio })).json();
}

/** Host: the next clip newer than `after` (long-poll, up to 25 s). null = nothing yet: call again. */
export async function nextSay(code: string, after: number, signal?: AbortSignal): Promise<DeskClip | null> {
  const res = await call(`/api/desk/say?after=${after}`, code, { signal });
  if (res.status === 204) return null;
  const type = res.headers.get("content-type") ?? "audio/webm";
  const at = Number(res.headers.get("x-at"));
  return { id: Number(res.headers.get("x-id")), blob: await res.blob(), type, at: Number.isFinite(at) && at > 0 ? at : null };
}

/** Host: send VoiceOS's spoken answer (recorded from the Mac mic) for the clip `sayId` (audio/*, <= 3 MB). */
export async function postReply(code: string, audio: Blob, sayId?: number): Promise<{ id: number }> {
  const headers: Record<string, string> = { "content-type": audio.type || "audio/webm" };
  if (sayId !== undefined) headers["x-say-id"] = String(sayId);
  return (await call("/api/desk/reply", code, { method: "POST", headers, body: audio })).json();
}

/** Phone: the next reply newer than `after` (long-poll, up to 25 s). null = nothing yet: call again. */
export async function nextReply(code: string, after: number, signal?: AbortSignal): Promise<DeskReply | null> {
  const res = await call(`/api/desk/reply?after=${after}`, code, { signal });
  if (res.status === 204) return null;
  const sayId = res.headers.get("x-say-id");
  return {
    id: Number(res.headers.get("x-id")), sayId: sayId ? Number(sayId) : null,
    blob: await res.blob(), type: res.headers.get("content-type") ?? "audio/webm",
  };
}

/** Host: the clip finished playing on the Mac (the phone then shows "Mac heard you"). */
export async function markPlayed(code: string, id: number): Promise<{ ok: true }> {
  return (await call("/api/desk/played", code, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })).json();
}

/** Both: who is online (seen in the last 5 s), frames per second, and the latest frame/say/played times. */
export async function status(code: string): Promise<DeskStatus> {
  return (await call("/api/desk/status", code)).json();
}
