// What the PC agent shows in the pill, in fixed words per tool (brief agent-wire, 2026-11-12): the exact thing a
// permanent call asks to confirm, what is going on while it works, and at the end what actually ran. Built only from
// the checked arguments and the loop's own record of what ran, never from the model's claim about what it did (in the
// eval it said "closed Spotify" after closing something else). For a question, the model's answer is the result.
// Pure: none of this text is ever logged.
import { fileLabel, isFullPath } from "../control/files";
import { REFUSALS } from "../control/safety";
import { MAX_LONG_PILL_CHARS } from "../control/pageProtocol";
import type { AgentOutcome, AgentStep, ToolCall } from "./loop";
import { folderWord } from "./actPaths";
import { knownFolder } from "./folders";
import { chatPlace, type FrontWindow, isBrowser, isCalendarPage } from "./sends";
import { readsOnly } from "./tools";
import { calendarEvent, draftNeedsPaste, emailDraft, recipients } from "./compose";
import { siteDomain, siteSearchGoesTo } from "./web";
import { SETTINGS_PAGES, type SettingsPage } from "./settingsPages";
import { durationWords } from "./timers";

/** The usual time a pill message stays (the voice controller's MESSAGE_MS): the floor for anything longer. */
const MESSAGE_MS = 5000;
/**
 * Silent reading of English non-fiction averages 238 words a minute in adults (Brysbaert 2019, a meta-analysis of
 * 190 studies, Journal of Memory and Language 109). A pill is read in a glance away from the work, by readers slower
 * than the average too, so the time allows a quarter less: 180.
 */
export const WORDS_PER_MINUTE = 180;
/** Time to notice the pill changed and look up at it, before reading starts. */
const LOOK_UP_MS = 1000;
/** Even the longest answer goes after this: a newer phrase replaces it sooner anyway. */
export const ANSWER_MAX_MS = 30_000;
const MS_PER_MINUTE = 60_000;
/** One action in "what ran" is cut to this, so a long typed text does not crowd out the rest. */
const RAN_ITEM_CHARS = 80;
const RAN_JOIN = " · ";
const CONFIRM_TAIL = ". Say confirm, or no";

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** Characters that change how the text around them shows (direction overrides) or do not show at all. */
const HIDDEN_OR_REORDERING = /[\p{Cf}\u115f\u1160\u3164\uffa0\u2800]/u;

const HIDDEN_OR_REORDERING_ALL = new RegExp(HIDDEN_OR_REORDERING.source, "gu");

/** Line breaks and tabs become spaces: the pill is one paragraph. */
function oneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
}

const text = (v: unknown): string => (typeof v === "string" ? oneLine(v) : "");
const quoted = (v: unknown): string => `“${text(v)}”`;

/** "tool.argument" that is only ever text for a person to read: never a command, a path or a name. */
const FREE_TEXT: ReadonlySet<string> = new Set([
  "type_text.text", "set_clipboard.text", "write_note.text", "compose_email.subject", "calendar_event.title", "calendar_event.details",
]);
const POWER_WORDS: Readonly<Record<string, string>> = { sleep: "Put the PC to sleep", restart: "Restart the PC", shut_down: "Shut down the PC" };
const MEDIA_WORDS: Readonly<Record<string, string>> = { play_pause: "Press play/pause", next: "Skip to the next track", previous: "Go back a track", mute: "Press mute" };
const MEDIA_ACTION_WORDS: Readonly<Record<string, string>> = {
  play: "Play the paused media", pause: "Pause what is playing", next: "Skip to the next track", previous: "Go back a track", now_playing: "Check what is playing",
};
const RADIO_WORDS: Readonly<Record<string, string>> = { wifi: "Wi-Fi", bluetooth: "Bluetooth" };

/** " in Chrome (Work)" when the owner named a profile; "" otherwise. */
const inProfile = (account: unknown): string => (text(account) === "" ? "" : ` in Chrome (${text(account)})`);

/** compose_email's words: who to, the subject, and where; never the body (it can be long, and it is only a draft). */
function draftWords(a: Record<string, unknown>): string {
  const to = recipients(a.to);
  const who = to.ok ? to.list.join(", ") : text(a.to);
  const where = a.via === "mail_app" ? " in your mail app" : inProfile(a.account);
  return `Open an email draft${who !== "" ? ` to ${who}` : ""}${text(a.subject) !== "" ? `: ${quoted(a.subject)}` : ""}${where}`;
}

/** zip_files' paths as the pill shows them: the one path, or how many. */
function zipWhat(paths: unknown): string {
  const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === "string") : [];
  return list.length === 1 ? text(list[0]) : `${list.length} items`;
}

/** Fixed words for one checked call. The model's own "why" for a command is never part of it. */
export function describeCall(call: ToolCall): string {
  const a = call.args;
  switch (call.name) {
    case "system_info":
      return `Check the PC (${text(a.topic)})`;
    case "list_windows":
      return "List the open windows";
    case "find_apps":
      return `Look for the app ${quoted(a.query)}`;
    case "find_files":
      return `Search files for ${quoted(a.query)}`;
    case "read_file":
      return `Read ${text(a.path)}`;
    case "read_screen":
      return text(a.window) === "" ? "Read the front window" : `Read the window ${quoted(a.window)}`;
    case "open":
      return `Open ${quoted(isFullPath(text(a.what)) ? fileLabel(text(a.what)) : a.what)}${typeof a.screen === "number" ? ` on screen ${a.screen}` : ""}`;
    case "focus_window":
      return `Bring ${quoted(a.window)} to the front`;
    case "click": {
      const how = a.button === "double" ? "Double-click" : a.button === "right" ? "Right-click" : "Click";
      return `${how} ${quoted(a.target)}`;
    }
    case "type_text":
      return `Type ${quoted(a.text)}`;
    case "press_keys":
      return `Press ${text(a.keys)}`;
    case "scroll":
      return `Scroll ${text(a.direction)}${typeof a.amount === "string" && a.amount !== "normal" ? ` (${a.amount})` : ""}`;
    case "window_action":
      return windowAction(a.action, a.screen, a.window);
    case "set_volume":
      if (typeof a.level === "number") return `Set the volume to ${a.level}%`;
      return a.mute === false ? "Unmute the sound" : "Mute the sound";
    case "set_brightness":
      return `Set the brightness to ${String(a.level)}%`;
    case "set_theme":
      return `Switch Windows to ${text(a.mode)} mode`;
    case "read_clipboard":
      return "Read the clipboard";
    case "set_clipboard":
      return `Put ${quoted(a.text)} on the clipboard`;
    case "lock_pc":
      return "Lock the PC";
    case "power":
      return POWER_WORDS[text(a.action)] ?? "Change the PC's power";
    case "set_timer": {
      const ms = (typeof a.minutes === "number" ? a.minutes * 60_000 : 0) + (typeof a.seconds === "number" ? a.seconds * 1000 : 0);
      return `Set a ${durationWords(ms)} timer${text(a.about) === "" ? "" : `: ${quoted(a.about)}`} (lost if the launcher quits)`;
    }
    case "list_timers":
      return "List the timers";
    case "look_at_screen":
      return typeof a.screen === "number" ? `Look at screen ${a.screen}` : "Look at the active window";
    case "cancel_timer":
      return a.all === true ? "Cancel every timer" : `Cancel timer ${String(a.id)}`;
    case "open_settings": {
      const page = Object.prototype.hasOwnProperty.call(SETTINGS_PAGES, text(a.page)) ? SETTINGS_PAGES[text(a.page) as SettingsPage].label : text(a.page);
      return `Open Settings at ${page}`;
    }
    case "media_key":
      return MEDIA_WORDS[text(a.key)] ?? "Press a media key";
    case "open_with":
      return `Open ${text(a.path)} in ${quoted(a.app)}`;
    case "zip":
      return `Zip ${text(a.path)}`;
    case "unzip":
      return text(a.destination) === "" ? `Unzip ${text(a.path)}` : `Unzip ${text(a.path)} into ${text(a.destination)}`;
    case "zip_files":
      return `Zip ${zipWhat(a.paths)} into ${text(a.destination)}`;
    case "media":
      return MEDIA_ACTION_WORDS[text(a.action)] ?? "Control what is playing";
    case "set_radio":
      return `Turn ${RADIO_WORDS[text(a.radio)] ?? "a radio"} ${a.on === true ? "on" : "off"}`;
    case "compose_email":
      return draftWords(a);
    case "calendar_event": {
      const event = calendarEvent(a);
      const when = event.ok ? event.event.shown : text(a.start);
      return `Open a calendar event: ${quoted(a.title)}, ${when}${inProfile(a.account)}`;
    }
    case "copy_file":
      return `Copy ${text(a.path)} to ${text(a.to)}`;
    case "rename_file":
      return `Rename ${text(a.path)} to ${quoted(a.name)}`;
    case "write_note":
      return text(a.title) === "" ? `Make a note: ${quoted(a.text)}` : `Add ${quoted(a.text)} to the note ${quoted(a.title)}`;
    case "save_screenshot":
      return typeof a.screen === "number" ? `Save a screenshot of screen ${a.screen}` : "Save a screenshot of every screen";
    case "search_web": {
      const site = siteDomain(a.site)?.replace(/^www\./, "") ?? text(a.site);
      const where = a.query !== undefined ? (a.site !== undefined ? `Search ${site} for ${quoted(a.query)}` : `Search Google for ${quoted(a.query)}`) : `Go to ${siteDomain(a.site) ?? text(a.site)}`;
      return text(a.profile) === "" ? where : `${where} in Chrome (${text(a.profile)})`;
    }
    case "close_window":
      return text(a.window) === "" ? "Close the front window" : `Close the window ${quoted(a.window)}`;
    case "delete_to_recycle_bin":
      return `Delete to the Recycle Bin: ${text(a.path)}`;
    case "move_file":
      return `Move ${text(a.path)} to ${text(a.to)}`;
    case "list_folder": {
      const known = knownFolder(text(a.folder));
      return `List what is in ${known ? folderWord(known) : text(a.folder)}`;
    }
    case "make_folder": {
      const known = knownFolder(text(a.place));
      const where = known === "desktop" ? "on the Desktop" : known ? `in ${folderWord(known)}` : `in ${quoted(a.place)}`;
      return `Make the folder ${quoted(a.name)} ${where}`;
    }
    case "run_command":
      return `Run this command: ${text(a.command)}`;
    case "start_claude":
      return `Start “Claude Code” in ${text(a.folder)}: ${quoted(a.task)}`;
    case "answer":
      return "Answer";
    default:
      return "Use a tool the app does not have";
  }
}

/** "the front window", or the window the call names. */
function windowAction(action: unknown, screen: unknown, window: unknown): string {
  const w = typeof window === "string" && text(window) !== "" ? quoted(window) : "the front window";
  switch (action) {
    case "minimize":
      return `Minimize ${w}`;
    case "maximize":
      return `Maximize ${w}`;
    case "restore":
      return `Restore ${w}`;
    case "snapLeft":
      return `Snap ${w} left`;
    case "snapRight":
      return `Snap ${w} right`;
    case "move":
      return typeof screen === "number" ? `Move ${w} to screen ${screen}` : `Move ${w}`;
    default:
      return `Change ${w}`;
  }
}

/** Wi-Fi off cuts the PC off the network the phone reaches it through: it can't be undone from the phone. */
export const WIFI_OFF_WARNING = "Your phone will lose the connection to this PC";
const isWifiOff = (call: ToolCall): boolean => call.name === "set_radio" && call.args.radio === "wifi" && call.args.on === false;

/**
 * The pill text that asks to confirm `call`: shown in full or not at all. "too_long": it does not fit the long pill.
 * "unshowable": a shown argument holds a line break, an invisible or a direction-changing character, or spacing the
 * pill would change, so what it shows could differ from what would run. A "confirm" counts only for this exact text.
 */
export function confirmText(call: ToolCall): { ok: true; text: string } | { ok: false; reason: "too_long" | "unshowable" } {
  for (const [key, arg] of Object.entries(call.args)) {
    if (key === "why") continue; // the model's own "why" is never shown
    if (call.name === "compose_email" && key === "body") continue; // never shown either: a draft's text is the owner's to read in the draft
    for (const value of Array.isArray(arg) ? arg : [arg]) {
      if (typeof value !== "string") continue;
      // The pill makes one line with single plain spaces: anything that changes by that would run as other than shown.
      // Plain spaces at the ends are trimmed by what runs too; doubled ones change nothing in free text.
      const plain = value.replace(/^ +| +$/g, "");
      const shownAs = FREE_TEXT.has(`${call.name}.${key}`) ? plain.replace(/ {2,}/g, " ") : plain;
      if (CONTROL.test(value) || HIDDEN_OR_REORDERING.test(value) || shownAs !== oneLine(value)) return { ok: false, reason: "unshowable" };
    }
  }
  // power asks as a plain question: "Restart the PC now? Say confirm, or no". Wi-Fi off warns that the phone drops.
  const shown = call.name === "start_claude" ? `${describeCall(call)}. It can change files there${CONFIRM_TAIL}` : call.name === "power" ? `${describeCall(call)} now? Say confirm, or no` : isWifiOff(call) ? `${describeCall(call)}? ${WIFI_OFF_WARNING}${CONFIRM_TAIL}` : `${describeCall(call)}${CONFIRM_TAIL}`;
  return shown.length <= MAX_LONG_PILL_CHARS ? { ok: true, text: shown } : { ok: false, reason: "too_long" };
}

/** "ctrl+enter" as "Ctrl+Enter". */
function keysLabel(keys: unknown): string {
  return text(keys).split("+").map((k) => (k === "" ? k : `${k[0]!.toUpperCase()}${k.slice(1)}`)).join("+");
}

/** Names people know for the processes Enter is most often pressed in; anything else by its process name. */
const APP_NAMES: Readonly<Record<string, string>> = {
  code: "Visual Studio Code", windowsterminal: "Windows Terminal", powershell: "PowerShell", pwsh: "PowerShell",
  cmd: "Command Prompt", explorer: "File Explorer", python: "Python",
  chrome: "Chrome", msedge: "Edge", firefox: "Firefox", brave: "Brave", opera: "Opera", vivaldi: "Vivaldi", arc: "Arc",
};
const MAX_APP_LABEL = 40;

function appLabel(process: string): string {
  const raw = oneLine(process).replace(HIDDEN_OR_REORDERING_ALL, "").replace(/\.exe$/i, "");
  return APP_NAMES[raw.toLowerCase()] ?? (raw.slice(0, MAX_APP_LABEL) || "an unknown app");
}

/** Store apps (Calculator, Microsoft Store…) draw inside ApplicationFrameHost: only the title names the app. */
function isFrameHost(process: string): boolean {
  return oneLine(process).replace(/\.exe$/i, "").toLowerCase() === "applicationframehost";
}

/**
 * The app a window belongs to, for the pill. A Store app is named by its title, but the title is set by the app
 * itself, so it is always quoted after a fixed "the Store app" the app can't change (security review of 963c515).
 */
function windowAppLabel(win: { process: string; title: string }): string {
  if (!isFrameHost(win.process)) return appLabel(win.process);
  const title = cutAtWord(oneLine(win.title).replace(HIDDEN_OR_REORDERING_ALL, ""), MAX_APP_LABEL);
  return title === "" ? "a Store app" : `the Store app “${title}”`;
}

/** For the executor's own questions (askText.ts). */
export const appLabelOf = windowAppLabel;

/** Characters of the front window's title in a send's confirm: enough to tell the chat or the mail. */
const SEND_TITLE_CHARS = 60;
const SEND_TAIL = ": this sends what is typed";
const TYPED_TAIL = ": this may send or post what was typed";

/**
 * The confirm text for a call that would send (sends.ts): what goes out and where, so the owner can tell before
 * saying yes ("Press enter in Discord (“#general - Discord”): this sends what is typed"). The title is screen text:
 * one line, cut, for the pill only. Without a chat window to name (the read failed) it is the plain confirm text.
 */
export function sendConfirmText(call: ToolCall, front: FrontWindow | null): ReturnType<typeof confirmText> {
  const plain = confirmText(call);
  if (!plain.ok) return plain;
  // Wi-Fi off asks for itself, with its warning (confirmText); no window is involved.
  if (isWifiOff(call)) return plain;
  let head: string;
  if (call.name === "compose_email") {
    // It asks for an address the owner did not say, text read earlier, or a body that goes on the clipboard (sends.ts):
    // nothing is sent, but a body that fits is in the address that opens, so it reaches Google or the mail app when
    // the owner says confirm. The body itself is never shown.
    const made = emailDraft(call.args);
    const inAddress = made.ok && made.draft.pasteBody === null ? (made.draft.via === "mail_app" ? ", with the message in the link" : ", with the message in Gmail's address") : "";
    head = `${describeCall(call)}${draftNeedsPaste(call.args) ? ", with the message on the clipboard to paste" : inAddress} (not sent)`;
  } else if (call.name === "calendar_event") {
    // Nothing is saved, but the title and details are already in the address that opens (sends.ts).
    const details = text(call.args.details);
    head = `${describeCall(call)}${details !== "" ? `, with the details ${quoted(details)}` : ""}: this text goes to Google Calendar's address, not saved`;
  } else if (call.name === "open") {
    head = `Open ${quoted(call.args.what)}: the whole address goes to that site`;
  } else if (call.name === "search_web") {
    const goesTo = call.args.site !== undefined ? siteSearchGoesTo(call.args.site) : "Google";
    head = `${describeCall(call)}${call.args.query !== undefined ? `: these words go to ${goesTo}` : ": a site you did not name"}`;
  } else if (call.name === "set_clipboard") {
    head = `${describeCall(call)}: words you did not say`;
  } else {
    if (front === null) return plain;
    const place = chatPlace(front);
    const keys = keysLabel(call.args.keys);
    if (place === null && call.name === "click" && isCalendarPage(front)) {
      head = `${describeCall(call)} in Google Calendar: this saves the event to your calendar`;
    } else if (place === null) {
      // Enter outside the allow list (sends.ts): it may run or submit something, so the owner hears which app.
      if (call.name !== "press_keys") return plain;
      // In a browser that is not a chat or mail site, Enter asks only because the agent typed first (sends.ts).
      head = `Press ${keys} in ${windowAppLabel(front)}${isBrowser(front) ? TYPED_TAIL : ""}`;
    } else {
      const title = cutAtWord(oneLine(front.title).replace(HIDDEN_OR_REORDERING_ALL, ""), SEND_TITLE_CHARS);
      const where = `in ${place} (“${title}”)`;
      // A Send in a draft names the window, never a recipient from the request's own compose_email: the draft in
      // front may not be that one (review round 1 of PR #39).
      head = call.name === "press_keys" ? `Press ${keys} ${where}${SEND_TAIL}` : `${describeCall(call)} ${where}${SEND_TAIL}`;
    }
  }
  const shown = `${head}${CONFIRM_TAIL}`;
  return shown.length <= MAX_LONG_PILL_CHARS ? { ok: true, text: shown } : { ok: false, reason: "too_long" };
}

/**
 * close_window's confirm names the one window its words picked (permRules.pickWindowToClose), not the model's words:
 * the owner confirms a window. The title is screen text: one line, cut, for the pill only.
 */
export function closeConfirmText(win: { process: string; title: string }): string {
  // A Store app: "Close the window of the Store app “Calculator”", not "ApplicationFrameHost (“Calculator”)" (item 4).
  if (isFrameHost(win.process)) return `Close the window of ${windowAppLabel(win)}${CONFIRM_TAIL}`;
  const app = oneLine(win.process).replace(HIDDEN_OR_REORDERING_ALL, "") || "unknown app";
  const title = cutAtWord(oneLine(win.title).replace(HIDDEN_OR_REORDERING_ALL, ""), SEND_TITLE_CHARS);
  return `Close the window ${app} (“${title}”)${CONFIRM_TAIL}`;
}

const WORKING: Record<string, string> = {
  system_info: "Checking the PC…",
  list_windows: "Looking at the open windows…",
  find_apps: "Looking through your apps…",
  find_files: "Searching your files…",
  read_file: "Reading a file…",
  read_screen: "Reading the screen…",
  open: "Opening…",
  open_with: "Opening it in the app…",
  focus_window: "Switching windows…",
  click: "Clicking…",
  type_text: "Typing…",
  press_keys: "Pressing keys…",
  scroll: "Scrolling…",
  window_action: "Moving a window…",
  set_volume: "Changing the volume…",
  set_brightness: "Changing the brightness…",
  set_theme: "Switching the theme…",
  search_web: "Opening the browser…",
  read_clipboard: "Reading the clipboard…",
  set_clipboard: "Copying to the clipboard…",
  save_screenshot: "Taking a screenshot…",
  write_note: "Writing the note…",
  copy_file: "Copying a file…",
  rename_file: "Renaming…",
  media_key: "Pressing a media key…",
  open_settings: "Opening Settings…",
  set_timer: "Setting a timer…",
  lock_pc: "Locking the PC…",
  power: "Telling Windows…",
  list_timers: "Looking at the timers…",
  look_at_screen: "Looking at the screen…",
  cancel_timer: "Cancelling a timer…",
  zip: "Zipping…",
  zip_files: "Zipping…",
  unzip: "Unzipping…",
  media: "Talking to the media player…",
  set_radio: "Switching the radio…",
  compose_email: "Opening an email draft…",
  calendar_event: "Opening the calendar…",
  close_window: "Closing a window…",
  delete_to_recycle_bin: "Moving to the Recycle Bin…",
  move_file: "Moving a file…",
  list_folder: "Looking in a folder…",
  make_folder: "Making a folder…",
  run_command: "Running the command…",
  start_claude: "Starting Claude Code…",
  answer: "Answering…",
};

/** What the pill says while a tool runs: fixed words, never its arguments (they may come from a file or the screen). */
export function workingText(name: string): string {
  return Object.prototype.hasOwnProperty.call(WORKING, name) ? WORKING[name]! : "Working…";
}

/** How long a pill of `shown` stays: the usual message time, or reading time at WORDS_PER_MINUTE, up to a ceiling. */
export function readingMs(shown: string): number {
  const words = shown.split(/\s+/).filter((w) => w !== "").length;
  const ms = Math.round(LOOK_UP_MS + (words * MS_PER_MINUTE) / WORDS_PER_MINUTE);
  return Math.min(ANSWER_MAX_MS, Math.max(MESSAGE_MS, ms));
}

/** Cut at a word, with "…", to `max` characters. */
function cutAtWord(s: string, max: number): string {
  if (s.length <= max) return s;
  const room = s.slice(0, max - 1);
  const space = room.lastIndexOf(" ");
  return `${(space > max / 2 ? room.slice(0, space) : room).trimEnd()}…`;
}

// A tool the app does not have counts as an action (as before): only a known read, or a reading call, is left out.
const isAction = (step: AgentStep): boolean => step.call !== null && step.call.name !== "answer" && !readsOnly(step.call);

/** "Open “Notepad” · Type “hello”", cut to `max` with "and N more". Empty when no action ran. */
function ranList(steps: readonly AgentStep[], max: number): string {
  const items = steps.filter((s) => s.status === "ran" && isAction(s)).map((s) => cutAtWord(describeCall(s.call!), RAN_ITEM_CHARS));
  let shown = items.join(RAN_JOIN);
  for (let keep = items.length - 1; shown.length > max && keep >= 0; keep--) {
    shown = `${items.slice(0, keep).join(RAN_JOIN)}${keep > 0 ? RAN_JOIN : ""}and ${items.length - keep} more`;
  }
  return shown;
}

export interface ResultPill {
  text: string;
  tone: "info" | "ok" | "warn";
  /** Wraps over several lines instead of being cut (MAX_LONG_PILL_CHARS). */
  long: boolean;
}

/** Ends a short refusal with what ran before it, when something did. */
function withRan(head: string, tone: ResultPill["tone"], steps: readonly AgentStep[]): ResultPill {
  const tail = ". Done before that: ";
  const ran = ranList(steps, MAX_LONG_PILL_CHARS - head.length - tail.length);
  return ran === "" ? { text: head, tone, long: false } : { text: `${head}${tail}${ran}`, tone, long: true };
}

/** Why the last action that was asked about did not run. */
export type DeclineReason = "no" | "timeout" | "too_long" | "unshowable";

/**
 * The pill at the end of a request. A question (nothing but reads) shows the model's answer. Anything that changed
 * the PC shows what ran, in fixed words; an action that was tried but never ran says nothing changed, whatever the
 * answer claims. `stoppedBy` words a stop; `declined` says why a confirm did not go ahead.
 */
export function resultPill(
  result: { outcome: AgentOutcome; answer?: string; steps: readonly AgentStep[] },
  opts: { stoppedBy?: "voice" | "mouse"; declined?: DeclineReason; note?: string } = {},
): ResultPill {
  const { note } = opts;
  if (note === undefined) return pillFor(result, opts);
  // The brain's note (brainSwitch.ts): why the cloud failed replaces "the local AI didn't answer"; any other note comes first.
  if (result.outcome === "brain_failed") return withRan(oneLine(note), "warn", result.steps);
  const pill = pillFor(result, opts);
  return { text: cutAtWord(`${oneLine(note)}. ${pill.text}`, MAX_LONG_PILL_CHARS), tone: pill.tone, long: true };
}

function pillFor(
  result: { outcome: AgentOutcome; answer?: string; steps: readonly AgentStep[] },
  opts: { stoppedBy?: "voice" | "mouse"; declined?: DeclineReason },
): ResultPill {
  const { steps } = result;
  switch (result.outcome) {
    case "stopped":
      return withRan(opts.stoppedBy === "mouse" ? REFUSALS.mouse : REFUSALS.cancelled, "info", steps);
    case "limit_calls":
      return withRan("That took too many steps, so I stopped", "warn", steps);
    case "limit_time":
      return withRan("That took too long, so I stopped", "warn", steps);
    case "repeated_failure": {
      // Named only when it ran and failed. A refused call is the model's raw words, the very ones the rules stopped
      // (page text, a made-up address): none of them may reach the pill or the phone.
      const last = steps.at(-1);
      const what = last?.status === "failed" && last.call ? `: ${cutAtWord(describeCall(last.call), RAN_ITEM_CHARS)}` : "";
      return { ...withRan(`I couldn't do this, so I stopped${what}`, "warn", steps), long: true };
    }
    case "brain_failed":
      return withRan("The local AI didn't answer", "warn", steps);
    case "refused":
      // The loop's fixed sentence (refuse.ts); nothing was asked or run.
      return { text: oneLine(result.answer ?? ""), tone: "warn", long: true };
    case "answered":
      break;
  }
  const prefix = "Done: ";
  const answer = oneLine(result.answer ?? "");
  if (answer !== "" && steps.some((s) => s.status === "ran" && s.call?.name === "run_command")) {
    // A command's output is the point ("1 of 2 tests failed"): the model's reading of it leads, and what ran still
    // follows, cut to the room left (the confirm already showed the exact command line).
    const said = cutAtWord(answer, Math.floor(MAX_LONG_PILL_CHARS / 2));
    const done = ranList(steps, MAX_LONG_PILL_CHARS - said.length - RAN_JOIN.length - prefix.length);
    return { text: `${said}${RAN_JOIN}${prefix}${done}`, tone: "ok", long: true };
  }
  const ran = ranList(steps, MAX_LONG_PILL_CHARS - prefix.length);
  if (ran !== "") return { text: `${prefix}${ran}`, tone: "ok", long: true };
  const tried = steps.filter(isAction);
  if (tried.length > 0) {
    const declined = tried.filter((s) => s.status === "declined");
    if (declined.length === 0) return { text: "That didn't work, so nothing was changed", tone: "warn", long: false };
    return { text: declineText(opts.declined ?? "no", declined.at(-1)!.call!.name), tone: "info", long: false };
  }
  if (answer === "") return { text: REFUSALS.not_understood, tone: "warn", long: false };
  return { text: cutAtWord(answer, MAX_LONG_PILL_CHARS), tone: "ok", long: true };
}

function declineText(reason: DeclineReason, tool: string): string {
  switch (reason) {
    case "no":
      return "You said no, so nothing was changed";
    case "timeout":
      return "No answer in time, so nothing was changed";
    case "too_long":
      return `${tool === "run_command" ? "That command" : "That"} is too long to show, so nothing was changed`;
    case "unshowable":
      return "That can't be shown exactly, so nothing was changed";
  }
}
