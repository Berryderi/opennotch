// Calls that would send something out, and so wait for "confirm" on top of their tool's risk class (design: "send"
// is permanent). No tool sends by name, but Enter or a click on Send in a chat or mail window does, and opening a web
// address can carry text in any part of it. Pure: the app passes the front window's process and title, and what the
// owner said. A second layer: the click runner also checks the element it actually found (isRiskyName).
import { HIDDEN_CHARS, isRiskyName } from "../control/safety";
import type { ToolCall } from "./loop";
import { webNeedsConfirm } from "./web";
import { typedPlaceholder, typedTextFromUtterance } from "../control/text";
import { addressesNotSaid, draftNeedsPaste, recipients } from "./compose";

export interface FrontWindow {
  process: string;
  title: string;
}

/** Chat and mail apps by process name (lower case, no ".exe"), with the name the pill uses. */
const CHAT_PROCESSES: ReadonlyMap<string, string> = new Map([
  ["discord", "Discord"], ["slack", "Slack"], ["teams", "Teams"], ["ms-teams", "Teams"], ["whatsapp", "WhatsApp"],
  ["telegram", "Telegram"], ["signal", "Signal"], ["messenger", "Messenger"], ["outlook", "Outlook"], ["olk", "Outlook"],
  ["thunderbird", "Thunderbird"], ["hxoutlook", "Mail"], ["mail", "Mail"],
]);
const BROWSER_PROCESSES = new Set(["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"]);
/**
 * Sites in a browser tab's title (the title ends with the browser's name, so it is the tab's own): the chat and mail
 * apps above as sites, and web mail ("Proton Mail", "Yahoo Mail"). It can never be complete, so in a browser Enter
 * also asks once the agent has typed in the request (enterNeedsConfirm).
 */
const CHAT_SITES = /\b(gmail|outlook|discord|whatsapp|messenger|instagram|slack|teams|telegram|signal|google chat|mail)\b/i;
const SITE_NAMES: Readonly<Record<string, string>> = {
  gmail: "Gmail", outlook: "Outlook", discord: "Discord", whatsapp: "WhatsApp", messenger: "Messenger", instagram: "Instagram", slack: "Slack", teams: "Teams",
  telegram: "Telegram", signal: "Signal", "google chat": "Google Chat", mail: "Mail",
};

/** Keys that send in a message box, or press a Send button that has the focus. */
const SEND_KEYS = new Set(["enter", "ctrl+enter", "space"]);
/** Keys that run, send or submit what is typed in a window nobody listed (a terminal inside an editor, a REPL). */
const ENTER_KEYS = new Set(["enter", "ctrl+enter"]);

/**
 * Apps where Enter is harmless and expected, so it needs no confirm (follow-up 3: Enter fails closed elsewhere).
 * One line each on why: browsers (a search or an address; a chat or mail site still asks, see CHAT_SITES);
 * notepad, notepad++: a new line in a text file; winword, excel, powerpnt, onenote: a new paragraph, cell or line;
 * calculatorapp: equals.
 */
export const ENTER_FREE = new Set([...BROWSER_PROCESSES, "notepad", "notepad++", "winword", "excel", "powerpnt", "onenote", "calculatorapp"]);

const processOf = (front: FrontWindow): string => front.process.trim().toLowerCase().replace(/\.exe$/, "");

/** A browser window: Enter there may submit a form or post a comment on any site. */
export const isBrowser = (front: FrontWindow): boolean => BROWSER_PROCESSES.has(processOf(front));

/**
 * Enter or ctrl+enter where it may run or send something: anywhere but the allow list, or with no window in front. In
 * a browser, also once the agent typed earlier in the request (follow-up 4.2): the typed text may be a post or a
 * message on a site no list names. With nothing typed by the agent, Enter in a browser stays free.
 */
function enterNeedsConfirm(keys: string, front: FrontWindow | null, earlier: readonly ToolCall[]): boolean {
  if (!ENTER_KEYS.has(keys)) return false;
  if (front === null || !ENTER_FREE.has(processOf(front))) return true;
  return isBrowser(front) && earlier.some(putText);
}

/**
 * A call that may have put text in the front window: typing, a paste by key (security review of 89e2091: the
 * clipboard can hold anything), or any click. Which clicks paste can't be told from the model's words (a menu item in
 * another language, an icon, a right-click menu), so every click counts, as the erase rule counts every click as
 * select-all (security review of 6215316).
 */
export function putText(c: ToolCall): boolean {
  if (c.name === "type_text" || c.name === "click") return true;
  return c.name === "press_keys" && typeof c.args.keys === "string" && c.args.keys.toLowerCase().replace(/\s+/g, "") === "ctrl+v";
}

/** set_clipboard's text is the owner's own words, in order (the typing rule), and not one standing for others. */
const ownWords = (text: string, say: string): boolean => typedTextFromUtterance(text, say) && !typedPlaceholder(text);

/**
 * The calls that bring text from a file, a page or window, the clipboard or a command's output into the model: a body
 * written after one may carry it. run_command only exists when commands are turned on.
 */
export const TEXT_READS: ReadonlySet<string> = new Set(["read_file", "read_clipboard", "read_screen", "look_at_screen", "run_command"]);

/** Text a call carries that is not the owner's own words (set_clipboard's rule). Nothing there is nothing to ask about. */
const textNotSaid = (text: string, say: string): boolean => text.trim() !== "" && !ownWords(text.trim(), say);

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const DOTTED_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#:@\s]|$)/i;

/** The chat or mail app or site in front ("Discord", "Gmail"), or null when the front window is not one. */
export function chatPlace(front: FrontWindow | null): string | null {
  if (!front) return null;
  const process = front.process.trim().toLowerCase().replace(/\.exe$/, "");
  const app = CHAT_PROCESSES.get(process);
  if (app !== undefined) return app;
  if (!BROWSER_PROCESSES.has(process)) return null;
  const site = CHAT_SITES.exec(front.title.replace(HIDDEN_CHARS, ""))?.[1]?.toLowerCase();
  return site !== undefined ? SITE_NAMES[site] ?? null : null;
}

const isChatWindow = (front: FrontWindow | null): boolean => chatPlace(front) !== null;

/** Google Calendar in a browser tab (calendar_event's page): its Save adds the event to the owner's calendar. */
export function isCalendarPage(front: FrontWindow | null): boolean {
  return front !== null && isBrowser(front) && /\bgoogle calendar\b/i.test(front.title);
}

/** A click on Save (or Done, Add) on Google Calendar's event page: it saves what calendar_event filled in. */
const SAVE_WORDS = /\b(save|done|add)\b/i;

/**
 * open of a web address waits unless it is a bare http(s) site the owner named ("open github.com"). Any path, query,
 * fragment, port or user part, any other scheme (mailto:, file:, javascript:), or a site the owner did not say asks:
 * text read earlier could ride in any of them, even in the site's own name. Launcher names and file paths never ask.
 */
function openNeedsConfirm(what: string, say: string): boolean {
  // "C:\..." is a drive, not a scheme.
  const scheme = SCHEME.test(what) && !/^[a-z]:[\\/]/i.test(what);
  if (!scheme && !DOTTED_HOST.test(what)) return false;
  let url: URL;
  try {
    url = new URL(scheme ? what : `https://${what}`);
  } catch {
    return true;
  }
  const bare = (url.protocol === "https:" || url.protocol === "http:") && url.username === "" && url.password === "" && url.port === ""
    && url.pathname === "/" && url.search === "" && url.hash === "" && !/[\s@]/.test(what);
  if (!bare) return true;
  const site = url.hostname.replace(/^www\./, "");
  return !say.toLowerCase().includes(site);
}

/**
 * True when this exact call would send something and must wait for the owner's "confirm". `earlier`: the calls this
 * request tried before this one (the loop's callNeedsConfirm passes them).
 */
export function sendNeedsConfirm(call: ToolCall, front: FrontWindow | null, say: string, earlier: readonly ToolCall[]): boolean {
  const arg = (key: string): string => (typeof call.args[key] === "string" ? (call.args[key] as string) : "");
  if (call.name === "open") return openNeedsConfirm(arg("what").trim(), say);
  if (call.name === "search_web") return webNeedsConfirm(call.args, say);
  // A paste would carry it into a window around type_text's rule: text not said is shown before it goes on the clipboard.
  if (call.name === "set_clipboard") return !ownWords(arg("text"), say);
  if (call.name === "press_keys") {
    const keys = arg("keys").toLowerCase().replace(/\s+/g, "");
    return (SEND_KEYS.has(keys) && isChatWindow(front)) || enterNeedsConfirm(keys, front, earlier);
  }
  // Wi-Fi off always asks (review round 1 of PR #39): from the phone it cuts the link back, so it can't be undone there.
  if (call.name === "set_radio") return call.args.radio === "wifi" && call.args.on === false;
  // compose_email only opens a draft, but an address the owner did not say (read off the screen, or made up) and a
  // body that goes on the clipboard are shown first (issue #35: never an invented recipient).
  if (call.name === "compose_email") {
    const to = recipients(call.args.to);
    return !to.ok || addressesNotSaid(to.list, say).length > 0 || draftNeedsPaste(call.args) || textNotSaid(arg("subject"), say)
      // Text read earlier in this request may be in the body, and the body goes into the address (internal-note).
      || earlier.some((c) => TEXT_READS.has(c.name));
  }
  // calendar_event opens an address that already holds the title and details: text read from a file or a page would
  // reach Google before the owner saves (security row 9). Their own words, in order, open as before.
  if (call.name === "calendar_event") return textNotSaid(arg("title"), say) || textNotSaid(arg("details"), say);
  // The model's words for the target: send, submit, post (and the other risky words) anywhere in them; and Save on
  // the calendar event page (issue #35: the event is the owner's to save, or a confirmed click's).
  if (call.name === "click") return (isRiskyName(arg("target")) && isChatWindow(front)) || (isCalendarPage(front) && SAVE_WORDS.test(arg("target")));
  return false;
}
