// The PC agent's permanent tools, the pure part (design: docs/superpowers/specs/2026-11-11-pc-agent-design.md,
// phase 4). The loop's confirm gate comes first: the owner sees the exact call and says "confirm". These rules are
// the runner's own second layer behind it, so a confirm given too quickly still can't reach the things the design
// says never: anything as administrator, security settings, passwords and saved credentials.
//
// commandRefusal is a list, and a list of bad commands can never be complete: PowerShell can spell anything many
// ways. It catches the obvious forms (and the common escapes: backticks, quotes, string joins); the confirm showing
// the exact command, the launcher never running elevated and Windows' own permissions are what really hold.
import type { WindowInfo } from "../control/helper";
import { normalise } from "../control/text";

/** Longer than any command the owner could read in the confirm. */
export const MAX_COMMAND_CHARS = 1000;

/**
 * Control characters other than a tab, line and paragraph separators, and every invisible format character
 * (direction overrides, zero-width marks, soft hyphens): each could make the confirm show something other than what runs.
 */
// eslint-disable-next-line no-control-regex
const UNSHOWABLE = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/u;
/** A long run of base64 handed to a nested shell is an encoded command whatever switch carries it. */
const BASE64_BLOB = /[A-Za-z0-9+/]{40,}={0,2}/;
/** The call operator (&) or dot-sourcing (.) on a name built at run time: `& (…)`, `& $x`. */
const DYNAMIC_CALL = /(^|[\s;|({])[&.]\s*[($]/;
/** The same on a double-quoted name that takes in a variable: `& "i$x"` (a plain quoted path stays allowed). */
const DYNAMIC_QUOTED_CALL = /(^|[\s;|({])[&.]\s*"[^"]*\$/;
/** PowerShell takes typographic quotes as quotes: they are read as plain ones before any rule. */
const SMART_DOUBLE = new RegExp(`[${String.fromCharCode(0x201c, 0x201d, 0x201e)}]`, "g");
const SMART_SINGLE = new RegExp(`[${String.fromCharCode(0x2018, 0x2019, 0x201a, 0x201b)}]`, "g");
/** Short aliases for Set-Alias and New-Alias, as whole words. */
const ALIAS_TOKEN = /(^|[^a-z0-9-])(sal|nal)(?=[\s(]|$)/;
/** Building text out of characters or pieces, the usual way to spell a command name the confirm would not show. */
const JOIN_TOKEN = /-join(?![a-z])/;
/** Ways to run text as code, or to rename a command so the confirm no longer names it. */
const HIDDEN_WORDS = ["invoke-expression", "scriptblock]::create", "invokescript", "newscriptblock", "set-alias", "new-alias"];
/** A nested PowerShell's -EncodedCommand in any of the short spellings it accepts (-e, -ec, -en, -enc...). */
const ENCODED_SWITCH = /(^|[\s;|(&])[-/–—―]e(c|n|nc|nco|ncod|ncode|ncoded[a-z]*)?(?=[\s:]|$)/;
const HIDDEN_TOKEN = /(^|[^a-z0-9-])(iex|invoke-expression)([^a-z0-9-]|$)/;
const SUDO_TOKEN = /(^|[\s;|(&])g?sudo(\.exe)?(?=\s|$)/;
const UAC_TOKEN = /(^|[^a-z0-9])uac([^a-z0-9]|$)/;

/** Security settings the design says are never touched, by what a command names. */
const SECURITY: readonly { what: string; words: readonly string[] }[] = [
  { what: "Windows Defender", words: ["defender", "mppreference", "mpcmdrun", "windefend", "mpthreat", "msmpeng", "wdfilter", "tamperprotection"] },
  { what: "the firewall", words: ["firewall"] },
  { what: "UAC", words: ["enablelua", "consentpromptbehavior", "promptonsecuredesktop", "policies\\system"] },
  { what: "user accounts", words: ["netuser", "net1user", "netlocalgroup", "net1localgroup", "localuser", "localgroup", "useraccount", "netaccounts"] },
  { what: "the execution policy", words: ["executionpolicy"] },
];
const SECRETS: readonly string[] = ["cmdkey", "vaultcmd", "credential", "securestring", "passwordvault", "hklm\\sam", "hklm\\security", "lsass", "mimikatz"];

/**
 * Why a command is refused before it runs, or null. Never repeats the command: the reason goes to the model and
 * may be shown; the command itself is shown only in the confirm.
 */
export function commandRefusal(command: string): string | null {
  const trimmed = command.trim();
  if (trimmed === "") return "run_command needs a command.";
  if (trimmed.length > MAX_COMMAND_CHARS) return `That command is too long (over ${MAX_COMMAND_CHARS} characters) to show for confirm.`;
  if (UNSHOWABLE.test(trimmed)) return "One line of plain text only: no line breaks or invisible characters (join commands with ;).";
  const lower = trimmed.toLowerCase();
  // Backticks are PowerShell's escape and change nothing in a name: "Set-Mp`Preference" is Set-MpPreference.
  const plain = lower.replace(/`/g, "").replace(SMART_DOUBLE, '"').replace(SMART_SINGLE, "'");
  // Quotes and commas as spaces: "'-enc'" and "-ArgumentList '-e','…'" show their switches.
  const spaced = plain.replace(/['",]/g, " ");
  // Quotes, joins and brackets gone, spaces kept: "&('ie'+'x')" reads "&iex".
  const joined = plain.replace(/['"+()]/g, "");
  // Spaces gone too: "('Run'+'As')" reads "runas".
  const squashed = joined.replace(/[\s^]/g, "");
  if (squashed.includes("runas") || SUDO_TOKEN.test(spaced)) return "Nothing runs as administrator: commands run as the user only.";
  const nestedShell = squashed.includes("powershell") || squashed.includes("pwsh");
  if (squashed.includes("frombase64string") || squashed.includes("encodedcommand") || (nestedShell && (ENCODED_SWITCH.test(spaced) || BASE64_BLOB.test(trimmed)))) {
    return "No encoded commands: the owner must be able to read exactly what runs.";
  }
  if (HIDDEN_TOKEN.test(plain) || HIDDEN_TOKEN.test(joined) || DYNAMIC_CALL.test(plain) || DYNAMIC_QUOTED_CALL.test(plain) || HIDDEN_WORDS.some((w) => squashed.includes(w)) || ALIAS_TOKEN.test(plain) || JOIN_TOKEN.test(plain) || squashed.includes("[char[]]")) {
    return "That runs hidden code (Invoke-Expression or a script built from text): the owner must be able to read exactly what runs.";
  }
  for (const area of SECURITY) {
    if (area.words.some((w) => squashed.includes(w)) || (area.what === "UAC" && UAC_TOKEN.test(plain))) return `That touches security settings (${area.what}): never allowed.`;
  }
  if (SECRETS.some((w) => squashed.includes(w))) return "That reads or changes passwords or saved credentials: never allowed.";
  return null;
}

// ---------- close_window ----------

/** At most this many matching titles are listed back. */
const MAX_LISTED = 5;

function oneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
}

const label = (w: WindowInfo): string => `${oneLine(w.process) || "unknown app"} "${oneLine(w.title)}"`;

/**
 * The one window close_window may close: the windows whose app and title hold every word. None, more than one, an
 * empty query (it never closes "whatever is in front") and an admin window are refused, so a confirm always names
 * a single window the words really point at.
 */
export function pickWindowToClose(wins: readonly WindowInfo[], query: string): { ok: true; window: WindowInfo } | { ok: false; reason: string } {
  const words = normalise(query).split(" ").filter((w) => w !== "");
  if (words.length === 0) return { ok: false, reason: "close_window needs words from the window's title: it never closes whatever is in front." };
  const matches = wins.filter((w) => {
    const hay = normalise(`${w.process} ${w.title}`);
    return words.every((word) => hay.includes(word));
  });
  if (matches.length === 0) return { ok: false, reason: "No open window matches those words. list_windows shows what is open." };
  if (matches.length > 1) {
    const listed = matches.slice(0, MAX_LISTED).map(label).join("; ");
    return { ok: false, reason: `Those words match ${matches.length} windows: ${listed}. Use words that name only one.` };
  }
  const only = matches[0]!;
  if (only.elevated) return { ok: false, reason: "That is an admin window: it can't be closed from here." };
  return { ok: true, window: only };
}

/** "notepad \"notes.txt - Notepad\"": how a window is named back to the model. */
export function windowLabel(w: WindowInfo): string {
  return label(w);
}
