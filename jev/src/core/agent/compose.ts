// Wave 1 of "do anything" (issue #35): the pure part of compose_email and calendar_event. Both only open a page the
// owner finishes himself (a Gmail draft, a Google Calendar event form), so no sign-in, no stored credential and no
// API: the address carries everything. Nothing here is ever sent or saved by the tool; the owner taps Send or Save,
// or the agent clicks it behind a confirm (sends.ts). Pure: tested on any OS.

/** An address bar takes more, but some links through Windows, mail apps and Chrome's command line stop near 2,000. */
export const MAX_DRAFT_URL = 1800;
/** The body goes on the clipboard when it doesn't fit the address: no more than set_clipboard takes. */
export const MAX_BODY_CHARS = 4000;
export const MAX_SUBJECT_CHARS = 200;
export const MAX_RECIPIENTS = 10;
export const MAX_EVENT_TITLE_CHARS = 200;
export const MAX_EVENT_DETAILS_CHARS = 1000;
/** The longest event calendar_event makes, in days (a holiday, not a typo of a year). */
export const MAX_EVENT_DAYS = 31;

const GMAIL_COMPOSE = "https://mail.google.com/mail/?view=cm&fs=1";
const CALENDAR_NEW = "https://calendar.google.com/calendar/render?action=TEMPLATE";

/** A plain address: ASCII letters, digits and the usual marks before the @, a dotted domain after it. */
const ADDRESS = /^[a-z0-9._%+'-]{1,64}@[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** Invisible or direction-changing characters: what a confirm shows could differ from what opens. */
const HIDDEN = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

export type Checked<T> = ({ ok: true } & T) | { ok: false; reason: string };

/** The addresses in compose_email's `to` ("a@b.com, c@d.org"), each checked; none when it is left out or empty. */
export function recipients(raw: unknown): Checked<{ list: string[] }> {
  if (raw === undefined || raw === null) return { ok: true, list: [] };
  if (typeof raw !== "string") return { ok: false, reason: "to: one or more email addresses, separated by commas." };
  const list = raw.split(/[,;\s]+/).map((a) => a.trim()).filter((a) => a !== "");
  if (list.length > MAX_RECIPIENTS) return { ok: false, reason: `At most ${MAX_RECIPIENTS} addresses in one draft.` };
  const bad = list.find((a) => !ADDRESS.test(a));
  if (bad !== undefined) return { ok: false, reason: "to holds something that is not an email address: give the exact address, or leave to out so the owner fills it in." };
  return { ok: true, list: [...new Set(list.map((a) => a.toLowerCase()))] };
}

/** The request with spoken addresses written out: "sam at example dot com" reads "sam@example.com". */
function writtenOut(say: string): string {
  return say
    .toLowerCase()
    .replace(/\s+(at|@)\s+/g, "@")
    .replace(/\s+(dot|\.)\s+/g, ".")
    .replace(/\s*@\s*/g, "@");
}

/** Whole addresses in a text: each match runs as far as address characters go, so no part of a longer one counts alone. */
const ADDRESSES_IN = /[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g;

/** The whole addresses the owner said, lower case; quotes or dots stuck to the front ("'sam@x.com'") are not part of one. */
export function saidAddresses(say: string): Set<string> {
  return new Set([...writtenOut(say).matchAll(ADDRESSES_IN)].map((m) => m[0].replace(/^[.'-]+/, "").trim()));
}

/**
 * The addresses the owner did not say himself (typed or spoken). A draft to any of them waits for his confirm. Each
 * recipient must be exactly one whole address from the request: "am@example.com" or "sam@example.co" inside
 * "sam@example.com" is not one he said.
 */
export function addressesNotSaid(list: readonly string[], say: string): string[] {
  const said = saidAddresses(say);
  return list.filter((a) => !said.has(a.trim().toLowerCase()));
}

/** Domains kept for examples (RFC 2606): an address there that the owner did not say was made up by the model. */
const EXAMPLE_ADDRESS = /[@.](example\.(com|org|net)|example|test|invalid)$/i;

/**
 * Why compose_email's `to` can't be used at all, so the model hears it before the owner is asked anything: not an
 * address ("Sam"), or a made-up example one. Null when it can; any other address he did not say asks (sends.ts).
 */
export function unusableTo(raw: unknown, say: string): string | null {
  const to = recipients(raw);
  if (!to.ok) return `compose_email ${to.reason}`;
  if (!addressesNotSaid(to.list, say).some((a) => EXAMPLE_ADDRESS.test(a))) return null;
  return "compose_email to: the owner did not say that address and it is only an example one: leave to out so the owner fills it in.";
}

export type DraftVia = "gmail" | "mail_app";

export interface EmailDraft {
  /** The address that opens the draft: Gmail's compose page, or a mailto: link for the PC's own mail app. */
  url: string;
  via: DraftVia;
  to: string[];
  /** Set when the body did not fit the address: it goes on the clipboard instead, for the owner to paste. */
  pasteBody: string | null;
}

const enc = encodeURIComponent;

function draftUrl(via: DraftVia, to: readonly string[], subject: string, body: string): string {
  if (via === "mail_app") {
    const query = [subject !== "" ? `subject=${enc(subject)}` : "", body !== "" ? `body=${enc(body)}` : ""].filter((p) => p !== "").join("&");
    return `mailto:${to.map(enc).join(",")}${query !== "" ? `?${query}` : ""}`;
  }
  return `${GMAIL_COMPOSE}${to.length > 0 ? `&to=${enc(to.join(","))}` : ""}${subject !== "" ? `&su=${enc(subject)}` : ""}${body !== "" ? `&body=${enc(body)}` : ""}`;
}

/** Line breaks as the mail form wants them; nothing else in the body is changed. */
const bodyLines = (body: string): string => body.replace(/\r\n?/g, "\n");

/**
 * compose_email's arguments as the address that opens the draft. A body too long for MAX_DRAFT_URL leaves the address
 * (with to and subject only) and comes back as `pasteBody`; the call then waits for a confirm (sends.ts).
 */
export function emailDraft(args: Record<string, unknown>): Checked<{ draft: EmailDraft }> {
  const to = recipients(args.to);
  if (!to.ok) return to;
  const subject = typeof args.subject === "string" ? args.subject.trim() : "";
  if (subject.length > MAX_SUBJECT_CHARS) return { ok: false, reason: `A subject is at most ${MAX_SUBJECT_CHARS} characters.` };
  if (CONTROL.test(subject) || HIDDEN.test(subject)) return { ok: false, reason: "The subject must be one line of plain text." };
  const body = bodyLines(typeof args.body === "string" ? args.body : "");
  if (body.trim() === "") return { ok: false, reason: "compose_email needs the message's text." };
  if (body.length > MAX_BODY_CHARS) return { ok: false, reason: `An email body here is at most ${MAX_BODY_CHARS} characters.` };
  if (HIDDEN.test(body)) return { ok: false, reason: "The message holds invisible characters: write it as plain text." };
  const via: DraftVia = args.via === "mail_app" ? "mail_app" : "gmail";
  const whole = draftUrl(via, to.list, subject, body);
  if (whole.length <= MAX_DRAFT_URL) return { ok: true, draft: { url: whole, via, to: to.list, pasteBody: null } };
  const short = draftUrl(via, to.list, subject, "");
  if (short.length > MAX_DRAFT_URL) return { ok: false, reason: "The addresses and subject are too long for one draft." };
  return { ok: true, draft: { url: short, via, to: to.list, pasteBody: body } };
}

/** True when this compose_email call can't carry its body in the address: it goes on the clipboard (with a confirm). */
export function draftNeedsPaste(args: Record<string, unknown>): boolean {
  const d = emailDraft(args);
  return d.ok && d.draft.pasteBody !== null;
}

/** The body's first line, for a confirm: what the owner recognises his message by. */
export function firstLine(body: unknown): string {
  if (typeof body !== "string") return "";
  return body.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== "") ?? "";
}

// ---------- calendar_event ----------

/** "2026-12-04T15:00" (a time) or "2026-12-04" (all day): the owner's own clock, no zone. */
const WHEN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/;
const MS_HOUR = 3_600_000;
const MS_DAY = 24 * MS_HOUR;

interface When {
  /** The moment as if the owner's clock were UTC: only for arithmetic and printing, never a real instant. */
  at: number;
  allDay: boolean;
}

function parseWhen(raw: unknown): When | null {
  if (typeof raw !== "string") return null;
  const m = WHEN.exec(raw.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 0 : Number(m[4]), m[5] === undefined ? 0 : Number(m[5])];
  if (y < 2000 || y > 2100 || h > 23 || mi > 59) return null;
  const at = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(at);
  // 2026-02-30 rolls over to March: not a real day.
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return { at, allDay: m[4] === undefined };
}

const pad = (n: number, w = 2): string => String(n).padStart(w, "0");

/** Google's form: "20261204T150000" (a time on the owner's calendar) or "20261204" (a day). */
function googleWhen(at: number, allDay: boolean): string {
  const t = new Date(at);
  const day = `${pad(t.getUTCFullYear(), 4)}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}`;
  return allDay ? day : `${day}T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}00`;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Friday 4 December 2026, 15:00" (or without the time): how the result names the day, so a wrong one shows. */
export function whenWords(at: number, allDay: boolean): string {
  const t = new Date(at);
  const day = `${DAYS[t.getUTCDay()]} ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()}`;
  return allDay ? day : `${day}, ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

export interface CalendarEvent {
  url: string;
  title: string;
  /** "Friday 4 December 2026, 15:00 to 16:00", for the result and the pill. */
  shown: string;
}

/**
 * calendar_event's arguments as Google Calendar's "new event" address. start and end are the owner's local clock
 * ("2026-12-04T15:00", or "2026-12-04" for all day); a timed event without an end lasts an hour, an all-day one a day.
 */
export function calendarEvent(args: Record<string, unknown>): Checked<{ event: CalendarEvent }> {
  const title = typeof args.title === "string" ? args.title.trim() : "";
  if (title === "") return { ok: false, reason: "calendar_event needs a title." };
  if (title.length > MAX_EVENT_TITLE_CHARS) return { ok: false, reason: `A title is at most ${MAX_EVENT_TITLE_CHARS} characters.` };
  if (CONTROL.test(title) || HIDDEN.test(title)) return { ok: false, reason: "The title must be one line of plain text." };
  const details = typeof args.details === "string" ? args.details.replace(/\r\n?/g, "\n").trim() : "";
  if (details.length > MAX_EVENT_DETAILS_CHARS) return { ok: false, reason: `Details are at most ${MAX_EVENT_DETAILS_CHARS} characters.` };
  if (HIDDEN.test(details)) return { ok: false, reason: "The details hold invisible characters: write them as plain text." };
  const start = parseWhen(args.start);
  if (!start) return { ok: false, reason: "start: the local date and time as 2026-12-04T15:00, or 2026-12-04 for all day (system_info time gives today's date)." };
  let end: When;
  if (args.end === undefined || args.end === null || args.end === "") {
    end = { at: start.at + (start.allDay ? MS_DAY : MS_HOUR), allDay: start.allDay };
  } else {
    const given = parseWhen(args.end);
    if (!given) return { ok: false, reason: "end: the same form as start (2026-12-04T16:00, or 2026-12-05 for all day)." };
    if (given.allDay !== start.allDay) return { ok: false, reason: "start and end must both have a time, or both be whole days." };
    // A whole-day end is the last day of the event; Google's end is the day after it.
    end = start.allDay ? { at: given.at + MS_DAY, allDay: true } : given;
  }
  if (end.at <= start.at) return { ok: false, reason: "The event must end after it starts." };
  if (end.at - start.at > MAX_EVENT_DAYS * MS_DAY) return { ok: false, reason: `An event here is at most ${MAX_EVENT_DAYS} days long.` };
  const dates = `${googleWhen(start.at, start.allDay)}/${googleWhen(end.at, end.allDay)}`;
  const url = `${CALENDAR_NEW}&text=${enc(title)}&dates=${dates}${details !== "" ? `&details=${enc(details)}` : ""}`;
  if (url.length > MAX_DRAFT_URL) return { ok: false, reason: "The title and details are too long for one event: shorten the details." };
  const lastDay = end.at - MS_DAY;
  const shown = start.allDay
    ? lastDay === start.at ? whenWords(start.at, true) : `${whenWords(start.at, true)} to ${whenWords(lastDay, true)}`
    : end.at - start.at < MS_DAY && new Date(end.at).getUTCDate() === new Date(start.at).getUTCDate()
      ? `${whenWords(start.at, false)} to ${pad(new Date(end.at).getUTCHours())}:${pad(new Date(end.at).getUTCMinutes())}`
      : `${whenWords(start.at, false)} to ${whenWords(end.at, false)}`;
  return { ok: true, event: { url, title, shown } };
}
