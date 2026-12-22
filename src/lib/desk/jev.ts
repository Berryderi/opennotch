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

/** What GET /api/desk/jev says, as far as the PC page needs it. */
export type JevHealth = { ok?: boolean; speechReady?: boolean; speechFailed?: boolean };

/** The PC page's Jev line; null = not asked yet. */
export function jevStatusText(health: JevHealth | null): string {
  if (!health) return "Jev: checking…";
  if (!health.ok) return "Jev isn't running: it starts with the OpenNotch app";
  if (health.speechReady === false) {
    return health.speechFailed
      ? "Jev: couldn't download its speech model. Check the internet connection and free disk space; it keeps trying."
      : "Jev: downloading its speech model (first start only)…";
  }
  return "Jev ready: it acts on phone commands only (this PC's mic stays off)";
}

/** What the phone is told when a command could not reach jev. A 503 message is written for the person. */
export function jevFailureText(status: number | undefined, message: string): string {
  return status === 503 ? message : `jev could not run that: ${message}`;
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
  const over = (t: string): boolean => enc.encode(JSON.stringify({ text: t })).length > MAX_REPLY_TEXT_BYTES;
  let t = text;
  // A list to pick from loses whole items from its end and keeps the words that make it a list.
  if (over(t) && LIST_END.test(t)) {
    let body = t.replace(LIST_END, "");
    while (LAST_ITEM.test(body)) {
      body = body.replace(LAST_ITEM, "");
      t = `${body}, and more. Say a number`;
      if (!over(t)) break;
    }
  }
  while (t && over(t)) t = t.slice(0, Math.floor(t.length * 0.9));
  return t;
}

const LIST_END = /\. Say a number$/;
/** ", 7 name" at the end (with any "and 5 more" behind it). */
const LAST_ITEM = /, \d+ (?:(?!, \d+ )[\s\S])*$/;

/* ---- #29: answers on the phone as cards ---- */

/**
 * What kind of answer a text reply is, sent next to its text (optional: an older host sends none, an older phone
 * ignores it). confirm: the text is jev's exact confirm question, answered with "confirm" or `no`. choices: numbered
 * choices, answered with the number. done: a plain "it ran" line.
 */
export type ReplyCard = { kind: "confirm"; title: string; no: "no" | "stop" } | { kind: "choices"; choices: string[] } | { kind: "done" };

const MAX_CHOICES = 9;
const MAX_CHOICE_CHARS = 80;
const MAX_TITLE_CHARS = 48;
/** The only words a tap sends: what the person could say to answer a card. Checked on the server and in jev's bridge. */
const TAP_ANSWER = /^(confirm|no|stop|[1-9])$/;
export const isTapAnswer = (text: unknown): text is string => typeof text === "string" && TAP_ANSWER.test(text);
/** Does `word` answer this card: confirm or its own "no"/"stop" for a confirm, 1..n for n choices. */
export function tapFits(card: ReplyCard | undefined, word: unknown): boolean {
  if (!card || !isTapAnswer(word)) return false;
  if (card.kind === "confirm") return word === "confirm" || word === card.no;
  if (card.kind === "choices") return /^[1-9]$/.test(word) && Number(word) <= card.choices.length;
  return false;
}
/** The longest question a tap may name as the one it answers (the reply body limit). */
export const MAX_EXPECT_CHARS = 4000;

/** jev's confirm tails ("… Say confirm, or no", "Restart the PC now? Say confirm, or no", "Say confirm to click it, or stop"). */
const CONFIRM_TAIL = /(?:^|[.?!]?\s+)(?:now\?\s+)?Say confirm(?: to (click it))?, or (no|stop)\.?$/;

const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** jev repeating a question it waits on: "Say confirm, or no · <question>". */
const REMINDER = /^(?:Say confirm, or no|Say a number, or stop) · /;

/**
 * A card's title, by the kind of question: fixed words, and a name from the question only where that name is the thing
 * itself (a click, a key on a thing, closing a window). Everything else in a question is free text or a path, which
 * must never write the title. A question of no known kind is "Go ahead?"; the full question is shown under it.
 * $1, $2: what the kind's pattern captured.
 */
const TITLES: readonly (readonly [RegExp, string])[] = [
  [/^(Click|Double-click|Right-click) “([^”]+)”/, "$1 $2"],
  [/^Click /, "Click it"],
  [/^Press (\S+) on “([^”]+)”/, "Press $1 on $2"],
  [/^Press a media key$/, "Press a media key"],
  [/^(Right-click|Press [A-Za-z0-9+\/]+) in ([A-Za-z0-9 ._+-]+?)(?=:| \(|$)/, "$1 in $2"],
  [/^Press ([A-Za-z0-9+\/]+)/, "Press $1"],
  [/^Close the window of the Store app “([^”]+)”/, "Close $1"],
  [/^Close [^“]*“([^”]+)”/, "Close $1"],
  [/^Close /, "Close the window"],
  [/^Run this command:/, "Run this command"],
  [/^Run this in ([A-Za-z0-9 ._-]+?):/, "Run this in $1"],
  [/^Delete to the Recycle Bin:/, "Delete to the Recycle Bin"],
  [/^(Move|Copy|Rename|Unzip|Read) /, "$1 this"],
  [/^Zip \d+ items /, "Zip these"],
  [/^Zip /, "Zip this"],
  [/^Open an email draft/, "Open an email draft"],
  [/^Open a calendar event:/, "Open a calendar event"],
  [/^Open Settings at /, "Open Settings"],
  [/^Open /, "Open this"],
  [/^Type /, "Type this"],
  [/^Put [\s\S]* on the clipboard/, "Change the clipboard"],
  [/^Search /, "Search the web"],
  [/^Go to /, "Open a website"],
  [/^(?:Add|Make a note)\b/, "Save a note"],
  [/^Start “Claude Code” in /, "Start Claude Code"],
  [/^(Restart the PC|Shut down the PC|Put the PC to sleep|Lock the PC)$/, "$1"],
  [/^Turn (Wi-Fi|Bluetooth) (on|off)\b/, "Turn $1 $2"],
];

/** "Close the window of the Store app “Calculator”. Say confirm, or no" -> "Close Calculator?". */
export function confirmTitle(question: string): string {
  const asked = question.replace(REMINDER, "");
  const m = CONFIRM_TAIL.exec(asked);
  const action = (m ? asked.slice(0, m.index) : asked).replace(/\s+now$/, "").trim();
  if (action === "" && m?.[1]) return "Click it?";
  for (const [kind, title] of TITLES) {
    const found = kind.exec(action);
    if (found) return `${cut(title.replace(/\$(\d)/g, (_, n: string) => (found[Number(n)] ?? "").trim()), MAX_TITLE_CHARS - 1)}?`;
  }
  return "Go ahead?";
}

/** "Which one? 1 Calculator, 2 Calculator Plus. Say a number" (also "1. a 2. b", "1) a, 2) b") -> the labels, in order. */
export function numberedChoices(text: string): string[] {
  const body = text.replace(/^Jev asked:\s*/, "").replace(/[.,]?\s*Say a number(?:, or stop)?\.?$/, "");
  const first = /(?:^|[?:])\s*1[.)]?\s+/.exec(body); // after a question (or at the start): "I found 1 file and 2 folders" is no list
  if (!first) return [];
  let rest = body.slice(first.index + first[0].length);
  const labels: string[] = [];
  for (let n = 2; n <= MAX_CHOICES + 1; n++) {
    // The next item starts after a comma/semicolon (", 2 Final.docx"), or with a marked number ("2. b", "2) b"): a bare
    // " 2 " inside a name ("Report 2 draft.docx") is not a break. A separator seen twice is ambiguous: no buttons then,
    // so a row can never show one file while its number picks another.
    const sep = `(?:[,;]\\s+${n}[.)]?|\\s+${n}[.)])\\s+`;
    if ((rest.match(new RegExp(sep, "g")) ?? []).length > 1) return [];
    const next = new RegExp(sep).exec(rest);
    if (!next) {
      labels.push(rest);
      break;
    }
    labels.push(rest.slice(0, next.index));
    rest = rest.slice(next.index + next[0].length);
  }
  const clean = labels.map((l) => l.trim().replace(/[,;.]$/, "").trim());
  return clean.length >= 2 && clean.length <= MAX_CHOICES && clean.every(Boolean) ? clean.map((l) => cut(l, MAX_CHOICE_CHARS)) : [];
}

/** The question before numbered choices ("Which one? 1 a, 2 b" -> "Which one?"); "Which one?" when there is none. */
export function choicesQuestion(text: string): string {
  const body = text.replace(/^Jev asked:\s*/, "");
  const first = /(?:^|[?:])\s*1[.)]?\s+/.exec(body);
  const q = first ? body.slice(0, first.index + (/^[?:]/.test(first[0]) ? 1 : 0)).trim() : "";
  return q ? cut(q, MAX_TITLE_CHARS * 2) : "Which one?";
}

/** Past tense for the first word of what ran ("Open" -> "Opened"); unknown verbs are left alone (null). */
const PAST: Readonly<Record<string, string>> = {
  Open: "Opened", Close: "Closed", Set: "Set", Read: "Read", List: "Listed", Zip: "Zipped", Unzip: "Unzipped", Type: "Typed",
  Switch: "Switched", Snap: "Snapped", Search: "Searched", Scroll: "Scrolled", Run: "Ran", Restore: "Restored", Rename: "Renamed",
  Put: "Put", Press: "Pressed", Move: "Moved", Minimize: "Minimized", Maximize: "Maximized", Make: "Made", Look: "Looked",
  Delete: "Deleted", Copy: "Copied", Bring: "Brought", Use: "Used", Unmute: "Unmuted", Save: "Saved", Mute: "Muted", Lock: "Locked",
  Change: "Changed", Cancel: "Cancelled", Check: "Checked", Skip: "Skipped", Go: "Went", Restart: "Restarted", Shut: "Shut",
  Find: "Found", Click: "Clicked", Start: "Started", Stop: "Stopped", Turn: "Turned", Send: "Sent", Paste: "Pasted", Show: "Showed",
  Hide: "Hid", Play: "Played", Pause: "Paused", Focus: "Focused",
};
/** Words in quotes (left alone: they may be what the owner typed), or a Windows path's drive and folders, up to its name. */
const QUOTED_OR_FOLDERS = /“[^”]*”|(?:[A-Za-z]:|<profile>)\\((?:[^\\:*?"<>|“”]+\\)*)(?=[^\\\s])/g;
/** "Open C:\Users\a\Documents\demo-app" -> "Open demo-app"; where something went keeps its last folder ("to Documents\a.pdf"). */
const shortPaths = (item: string): string =>
  item.replace(QUOTED_OR_FOLDERS, (found: string, folders: string | undefined, at: number) => {
    if (found.startsWith("“")) return found;
    const last = folders?.split("\\").at(-2);
    return last && /\b(?:to|into) $/.test(item.slice(0, at)) ? `${last}\\` : "";
  });

/** The confirm card showed the exact command before it ran, so the result does not read it out again. */
const COMMAND_ITEM = "Run this command: ";

const pastTense = (item: string): string | null => {
  if (item.startsWith(COMMAND_ITEM)) return "Ran the command";
  const [verb, ...rest] = shortPaths(item.trim()).split(" ");
  const past = verb ? PAST[verb] : undefined;
  return past ? [past, ...rest].join(" ").replace(/[“”]/g, "") : null;
};

/** "Done: Open “Calculator”" -> "Opened Calculator" (each " · " item); null when a verb is unknown. */
export function doneLine(reply: string): string | null {
  const note = LOOKED_NOTE.exec(reply)?.[0] ?? "";
  const ran = reply.slice(note.length);
  if (!ran.startsWith("Done: ")) return null;
  const items = ran.slice("Done: ".length).split(" · ").map(pastTense);
  return items.every((i): i is string => i !== null && i !== "") ? note + items.join(" · ") : null;
}

/** jev's words in front of an answer it looked at the screen for. */
const LOOKED_NOTE = /^I looked at your screen\. /;

const BARE_DONE = /^Done\.?$/;

/** "<answer> · Done: <what ran>", how jev ends a request that ran a command -> the answer, then whatever else ran. */
function commandReply(reply: string): string {
  const at = reply.lastIndexOf(" · Done: ");
  if (at < 1) return reply;
  const items = reply.slice(at + " · Done: ".length).split(" · ");
  const others = items.filter((i) => !i.startsWith(COMMAND_ITEM));
  if (others.length === items.length) return reply;
  const rest = others.length ? doneLine(`Done: ${others.join(" · ")}`) : "";
  return rest === null ? reply : [reply.slice(0, at), rest].filter(Boolean).join(" · ");
}

/** The text the phone shows and speaks, and what kind of answer it is. One line for "it ran" (no "Done" and then
 *  "Done: …" again); a question at the end is sent alone, so its card shows exactly that line. */
export function jevReply(answer: JevAnswer | null): { text: string; card?: ReplyCard } {
  const replies = answer && Array.isArray(answer.replies) ? answer.replies.filter((r): r is string => typeof r === "string" && r.trim() !== "").map((r) => r.trim()) : [];
  const last = replies.at(-1);
  if (last !== undefined) {
    const tail = CONFIRM_TAIL.exec(last);
    if (tail) return { text: last, card: { kind: "confirm", title: confirmTitle(last), no: tail[2] === "stop" ? "stop" : "no" } };
    const choices = numberedChoices(last);
    if (choices.length) return { text: last, card: { kind: "choices", choices } };
    const ran = replies.some((r) => r.includes("Done: "));
    const kept = ran ? replies.filter((r) => !BARE_DONE.test(r)) : replies;
    if (kept.length === 1 && (BARE_DONE.test(kept[0]!) || kept[0]!.replace(LOOKED_NOTE, "").startsWith("Done: "))) {
      return { text: doneLine(kept[0]!) ?? kept[0]!, card: { kind: "done" } };
    }
    return { text: kept.map(commandReply).join(" ") };
  }
  return { text: jevReplyText(answer) };
}

/** A card from untrusted JSON (the reply route and the phone both check it), or undefined. */
export function cleanCard(v: unknown): ReplyCard | undefined {
  if (!v || typeof v !== "object") return undefined;
  const c = v as { kind?: unknown; title?: unknown; no?: unknown; choices?: unknown };
  if (c.kind === "done") return { kind: "done" };
  if (c.kind === "confirm" && typeof c.title === "string" && c.title.trim() && (c.no === "no" || c.no === "stop")) {
    return { kind: "confirm", title: cut(c.title.trim(), MAX_TITLE_CHARS), no: c.no };
  }
  if (c.kind === "choices" && Array.isArray(c.choices)) {
    const choices = c.choices.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => cut(x.trim(), MAX_CHOICE_CHARS));
    if (choices.length >= 2 && choices.length === c.choices.length && choices.length <= MAX_CHOICES) return { kind: "choices", choices };
  }
  return undefined;
}

/** The reply body the host posts: the text cut to fit, and its card only when the text is whole and both fit. */
export function replyBody(text: string, card?: ReplyCard): { text: string; card?: ReplyCard } {
  const fit = fitReplyText(text);
  if (!card || fit !== text) return { text: fit };
  return new TextEncoder().encode(JSON.stringify({ text, card })).length <= MAX_REPLY_TEXT_BYTES ? { text, card } : { text };
}
