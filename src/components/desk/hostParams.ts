// URL params of /desk/host (Plan C in desk-lock.md). PURE (no imports, erasable TypeScript) so node --test runs it.
//   role=screen|audio|both (default both): "screen" only shares the screen (no clip playback, no reply recording);
//     "audio" only plays clips and records the reply (no screen share).
//   join=<6 digits>: use that existing session instead of creating one (the screen-only Mac joins the laptop's code).
// Anything else falls back to the defaults, so a plain /desk/host behaves exactly as before.

export type HostRole = "screen" | "audio" | "both";
export type HostParams = {
  role: HostRole;
  /** A valid 6-digit code to join, or null to create a session. */
  join: string | null;
  /** Set when `join` was given but is not 6 digits (the page says so instead of silently creating a session). */
  joinError: string | null;
};

const ROLES: readonly HostRole[] = ["screen", "audio", "both"];
const CODE = /^\d{6}$/;

export function parseHostParams(search: string | URLSearchParams): HostParams {
  const p = typeof search === "string" ? new URLSearchParams(search) : search;
  const rawRole = (p.get("role") ?? "").trim().toLowerCase();
  const role = (ROLES as readonly string[]).includes(rawRole) ? (rawRole as HostRole) : "both";
  const rawJoin = p.get("join");
  if (rawJoin === null || rawJoin.trim() === "") return { role, join: null, joinError: null };
  const join = rawJoin.replace(/[\s-]/g, ""); // "123 456" / "123-456" as read aloud or typed
  return CODE.test(join) ? { role, join, joinError: null } : { role, join: null, joinError: `“${rawJoin}” is not a 6-digit code` };
}

export const showsScreen = (role: HostRole) => role !== "audio";
export const playsAudio = (role: HostRole) => role !== "screen";

export const PREDELAY_DEFAULT_MS = 600;
export const PREDELAY_MAX_MS = 10_000;

/**
 * ?predelay=<ms>: the wait before each clip plays, so a helper on the Mac can press the VoiceOS agent hotkey first.
 * Default 600; 0 turns it off; whole milliseconds, capped at 10 s; junk or a negative value -> the default.
 */
export function parsePredelay(raw: string | null): number {
  if (raw === null || raw.trim() === "") return PREDELAY_DEFAULT_MS;
  const ms = Number(raw.trim().replace(/ms$/i, ""));
  if (!Number.isFinite(ms) || ms < 0) return PREDELAY_DEFAULT_MS;
  return Math.min(PREDELAY_MAX_MS, Math.round(ms));
}

/**
 * The output to auto-select: the first device whose label mentions BlackHole (the virtual mic VoiceOS listens to),
 * unless the person already picked one (or a device is already set). null = leave the choice alone.
 */
export function autoOutput(outputs: readonly { id: string; label: string }[], current: string, userPicked: boolean): string | null {
  if (userPicked || current) return null;
  const hit = outputs.find((o) => o.id && o.id !== "default" && /blackhole/i.test(o.label));
  return hit ? hit.id : null;
}
