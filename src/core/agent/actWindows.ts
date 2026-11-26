// Windows the PC agent may not type or press keys into, and apps it may not open (follow-up review, 2026-11-13).
// Undoable calls can add up to a command with no confirm: open PowerShell, type a line, press Enter. A command must go
// through run_command, which the owner confirms and which has its own rules, so from the agent:
// - no text and no key into a shell or console, the Run box, the Registry Editor, Task Scheduler (any mmc console) or
//   Task Manager (its "Run new task");
// - no address-bar, Run, Enter or Delete keys in File Explorer (typing a file name there stays allowed);
// - none of those apps opened.
// The owner can still say "open powershell" to the grammar: these rules are for the agent's calls only. The app is
// decided by its process name, never by a window title (a web page can be titled anything).
//
// COMMAND_PROCESSES is the hard refusal for known command windows only. It can't name every app that runs what is
// typed into it, and editors and IDEs (Code, Visual Studio, IntelliJ, PyCharm) are left off on purpose: typing in an
// editor is a normal request. Apps not on any list are handled by the loop instead: Enter waits for the owner's
// confirm in any app that is not on agent-guards' short safe list.
import type { WindowInfo } from "../control/helper";
import { normalise } from "../control/text";

/** Process names (lower case, without ".exe") of shells, consoles and the system tools that run commands. */
export const COMMAND_PROCESSES: ReadonlySet<string> = new Set([
  "powershell", "pwsh", "powershell_ise", "cmd", "windowsterminal", "conhost", "openconsole", "wsl", "wslhost", "bash", "mintty",
  "regedit", "mmc", "taskmgr",
  // The Start menu and its search box: typing a command there and pressing Enter runs it.
  "searchhost", "searchapp", "searchui", "cortana", "startmenuexperiencehost", "shellexperiencehost",
  // PowerToys Run: a launcher box that runs what is typed into it.
  "powertoys.powerlauncher",
  // Terminal apps, and the shells and remote sessions a console window is named after.
  "wezterm-gui", "wezterm", "alacritty", "hyper", "tabby", "kitty", "conemu", "conemu64", "conemuc", "conemuc64", "cmder",
  "putty", "plink", "ssh", "mobaxterm", "fluentterminal", "fluentterminal.app", "git-bash", "sh", "zsh", "fish", "nu",
  // WSL distributions started from their own app.
  "ubuntu", "ubuntu1804", "ubuntu2004", "ubuntu2204", "ubuntu2404", "debian", "kali", "opensuse-leap-15", "archlinux",
  // Language prompts (REPLs): what is typed runs as code.
  "python", "python3", "pythonw", "py", "node", "deno", "bun", "ruby", "irb", "perl", "php", "lua", "julia", "ghci",
]);
/**
 * File Explorer's keys to its address bar (ctrl+l, alt+d, f4) and the Run box (win+r), and Enter: it runs whatever the
 * address bar or a Run box holds (a Run box in another language has another title). open opens files instead.
 */
export const EXPLORER_BLOCKED_KEYS: ReadonlySet<string> = new Set(["ctrl+l", "alt+d", "f4", "win+r", "enter"]);

const COMMAND_WINDOW = "Typing or pressing keys into a command window is not allowed: use run_command, which the owner confirms.";
const EXPLORER_KEYS = "File Explorer's address bar and Run box are not for the agent: use run_command, which the owner confirms, or open.";
/**
 * Delete in File Explorer recycles the selected files: a delete around delete_to_recycle_bin and its confirm (the
 * "erase keys only when asked" rule passes when the owner said "delete"). Backspace there only goes back a folder.
 */
const EXPLORER_DELETE = "Delete in File Explorer removes files without the owner's confirm: use delete_to_recycle_bin, which the owner confirms.";

const processOf = (w: WindowInfo): string => w.process.toLowerCase().replace(/\.exe$/, "");

/** Explorer's own Run box ("Run" is its exact title; explorer also owns every folder window). */
const isRunBox = (w: WindowInfo): boolean => processOf(w) === "explorer" && w.title.trim() === "Run";

/** Whether `input` ("type", or a key chord) may go to window `w` from the agent; the refusal words when not. */
export function inputRefusal(w: WindowInfo, input: string): string | null {
  const proc = processOf(w);
  if (COMMAND_PROCESSES.has(proc) || isRunBox(w)) return COMMAND_WINDOW;
  if (proc === "explorer" && EXPLORER_BLOCKED_KEYS.has(input)) return EXPLORER_KEYS;
  if (proc === "explorer" && input === "delete") return EXPLORER_DELETE;
  return null;
}

/** Words that name a command app, alone ("cmd") or with ".exe"/".msc". */
const COMMAND_WORDS: ReadonlySet<string> = new Set(["powershell", "pwsh", "cmd", "wsl", "bash", "regedit", "taskschd", "mmc", "conhost", "terminal", "mintty"]);
const COMMAND_PHRASES: readonly string[][] = [["command", "prompt"], ["registry", "editor"], ["task", "scheduler"]];
/** "run", "the run box", "run dialog": the Run box, but not "running" or "runescape". */
const RUN_FILLERS: ReadonlySet<string> = new Set(["the", "run", "box", "dialog", "window", "command"]);

/** Refusal words when the agent's `open` names a command app, else null. */
export function commandOpenRefusal(what: string): string | null {
  const words = normalise(what)
    .split(" ")
    .filter((w) => w !== "")
    .map((w) => w.replace(/\.(exe|msc)$/, ""));
  const named =
    words.some((w) => COMMAND_WORDS.has(w)) ||
    COMMAND_PHRASES.some((phrase) => words.some((_, i) => phrase.every((p, j) => words[i + j] === p))) ||
    (words.includes("run") && words.every((w) => RUN_FILLERS.has(w)));
  return named ? "The agent can't open a command window: use run_command, which the owner confirms." : null;
}
