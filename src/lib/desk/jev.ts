// Pure helpers for the jev engine on the host page (no imports, erasable TypeScript, so node --test runs it).

/** What POST /api/desk/jev returns (jev's /v1/utterance answer). Untrusted: every field may be missing or junk. */
export type JevAnswer = { heard?: unknown; replies?: unknown; ok?: unknown };

export const MAX_REPLY_TEXT_BYTES = 4000; // the reply route accepts a 4 KB JSON body

/** Said on the phone the moment a clip reaches the PC, before jev answers (Andrei: the phone speaks twice per command). */
export const JEV_WORKING_TEXT = "Working on it…";

/** A reply to the same clip as the one being spoken is queued after it; a reply to a newer clip replaces it. */
export function replacesSpeech(spokenSayId: number | null | undefined, sayId: number | null | undefined): boolean {
  return spokenSayId == null || sayId == null || spokenSayId !== sayId;
}

/** The text the phone shows and speaks: jev's replies, else what it heard, else a plain notice. */
export function jevReplyText(answer: JevAnswer | null): string {
  if (!answer) return "jev did not answer.";
  const replies = Array.isArray(answer.replies) ? answer.replies.filter((r): r is string => typeof r === "string" && r.trim() !== "") : [];
  if (replies.length) return replies.join(" ");
  const heard = typeof answer.heard === "string" ? answer.heard.trim() : "";
  return heard ? `I heard "${heard}"` : "jev did not hear anything.";
}

/** Cut the text until {"text": ...} fits the reply route's limit. */
export function fitReplyText(text: string): string {
  const enc = new TextEncoder();
  let t = text;
  while (t && enc.encode(JSON.stringify({ text: t })).length > MAX_REPLY_TEXT_BYTES) t = t.slice(0, Math.floor(t.length * 0.9));
  return t;
}
