// Command windows (Andrei's decision, 2026-11-25 22:28): typing into a terminal is allowed, but Enter there runs the
// line, so it always waits for a spoken "confirm" that shows the exact line, whether the Enter comes from the grammar,
// an AI plan or the agent. A paste can carry a line break, which runs at once, so a paste into a terminal is never
// free either: only the keys of FREE_KEYS are. Admin windows stay refused elsewhere (the helper and the executor never
// act on them). The line is unknown until the run itself empties it (Esc, in ESC_CLEARS shells) and types it: text
// the owner or an earlier run left there would otherwise run along with what the confirm shows.
// Pure: the window's process name decides (never its title, which any app sets), and the line is only words the owner
// said (the typed-text rule), so it may be shown in the pill; it is never logged.
import { MAX_PILL_CHARS } from "./pageProtocol";

/** Shells, consoles, terminal apps, remote sessions and language prompts (lower case, no ".exe"). */
export const TERMINAL_PROCESSES: ReadonlySet<string> = new Set([
  "powershell", "pwsh", "powershell_ise", "cmd", "windowsterminal", "conhost", "openconsole", "wsl", "wslhost", "bash", "mintty",
  "wezterm-gui", "wezterm", "alacritty", "hyper", "tabby", "kitty", "conemu", "conemu64", "conemuc", "conemuc64", "cmder",
  "putty", "plink", "ssh", "mobaxterm", "fluentterminal", "fluentterminal.app", "git-bash", "sh", "zsh", "fish", "nu",
  "ubuntu", "ubuntu1804", "ubuntu2004", "ubuntu2204", "ubuntu2404", "debian", "kali", "opensuse-leap-15", "archlinux",
  "python", "python3", "pythonw", "py", "node", "deno", "bun", "ruby", "irb", "perl", "php", "lua", "julia", "ghci",
  // Claude Code's own console window (start_claude): the window belongs to claude.exe, not to its console host. The
  // Claude desktop app has the same name, so Enter there asks the same way.
  "claude",
]);

/** How the pill names a terminal: the common ones by their own names, any other by its process name. */
const TERMINAL_NAMES: Readonly<Record<string, string>> = {
  powershell: "PowerShell", pwsh: "PowerShell", powershell_ise: "PowerShell ISE", cmd: "Command Prompt",
  windowsterminal: "Windows Terminal", conhost: "the console", openconsole: "the console", wsl: "WSL", bash: "Bash",
  mintty: "Git Bash", "git-bash": "Git Bash", python: "Python", python3: "Python", py: "Python", node: "Node", claude: "Claude",
};
const MAX_NAME = 30;

const processOf = (w: { process: string }): string => w.process.trim().toLowerCase().replace(/\.exe$/, "");

export function isTerminal(w: { process: string }): boolean {
  return TERMINAL_PROCESSES.has(processOf(w));
}

export function terminalName(w: { process: string }): string {
  const proc = processOf(w);
  return TERMINAL_NAMES[proc] ?? proc.replace(/[^a-z0-9._-]/g, "").slice(0, MAX_NAME);
}

/** The key that runs the line. */
export const RUN_KEY = "enter";
/** The key that empties the line, in the shells of ESC_CLEARS only. */
export const CLEAR_KEY = "escape";

/**
 * Shells whose own window empties the command line on Esc (PowerShell's PSReadLine in its Windows mode, cmd). Not
 * Windows Terminal, conhost or OpenConsole (they host any shell, bash and WSL included, where Esc empties nothing),
 * nor bash, zsh, fish, WSL or a REPL. A program started from the shell gets the Esc instead (README limit).
 */
const ESC_CLEARS: ReadonlySet<string> = new Set(["powershell", "pwsh", "cmd"]);

export function escClearsLine(w: { process: string }): boolean {
  return ESC_CLEARS.has(processOf(w));
}

/**
 * Keys a terminal may get without asking: none of them pastes or runs. Any other key, today's ctrl+v and any chord
 * added to KEY_CHORDS later (shift+insert, ctrl+shift+v), may paste, and a pasted line break runs at once.
 */
const FREE_KEYS: ReadonlySet<string> = new Set([
  "tab", "shift+tab", "escape", "backspace", "delete", "space", "up", "down", "left", "right", "home", "end", "pageup",
  "pagedown", "ctrl+c",
]);

/** Whether a key for a terminal must be asked (grammar, plans) or refused (the agent) like a paste. Enter is not. */
export function mayPaste(keys: string): boolean {
  return keys !== RUN_KEY && !FREE_KEYS.has(keys);
}

/**
 * The confirm for Enter in a terminal: "Run this in PowerShell: dir? Say confirm, or no". Null when the line can't be
 * shown whole in one pill (too long, empty, or holding a line break or control character): then nothing is run.
 */
export function runLineAsk(w: { process: string }, line: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (line.trim() === "" || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}\u115f\u1160\u3164\uffa0\u2800]/u.test(line)) return null;
  const ask = `Run this in ${terminalName(w)}: ${line}? Say confirm, or no`;
  return ask.length <= MAX_PILL_CHARS ? ask : null;
}

/** The owner's own spoken "press enter" in a terminal on a line the run can't show whole: what is there will run. */
export function untypedLineAsk(w: { process: string }): string {
  return `Press Enter in ${terminalName(w)}: it runs the whole line there, which I can't show. Say confirm, or no`;
}

/** A key that may paste, or a right-click (`keys` "right-click"): a pasted line break runs at once. */
export function pasteAsk(w: { process: string }, keys: string): string {
  const action = keys === "right-click" ? "Right-click in" : `Press ${keys} in`;
  return `${action} ${terminalName(w)}: it may paste, and a pasted line break runs at once. Say confirm, or no`;
}
