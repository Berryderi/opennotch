// The PC agent's tool list (design: docs/superpowers/specs/2026-11-11-pc-agent-design.md). Pure data: names, what
// each does, its parameters as JSON Schema, and its risk class. The risk class is set here, in code, and decides
// whether a call waits for "confirm"; it is never taken from the model.
import { KNOWN_FOLDERS } from "./folders";

/** read: looks only. undoable: changes something the user can easily undo. permanent: waits for "confirm" every time. */
export type ToolRisk = "read" | "undoable" | "permanent";

export interface ToolSpec {
  name: string;
  /** One line the model sees. */
  description: string;
  risk: ToolRisk;
  /** JSON Schema for the arguments (object, additionalProperties false). */
  params: { type: "object"; properties: Record<string, object>; required: string[]; additionalProperties: false };
}

const obj = (properties: Record<string, object>, required: string[] = []): ToolSpec["params"] => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const str = (description: string): object => ({ type: "string", description });
/** Text that must not be empty: checked in code (checkArgs), so a blank value is an invalid call, whatever the model meant. */
const named = (description: string): object => ({ type: "string", description, minLength: 1 });
const int = (description: string, minimum: number, maximum: number): object => ({ type: "integer", description, minimum, maximum });
const oneOf = (description: string, values: readonly string[]): object => ({ type: "string", description, enum: values });

export const TOOLS: readonly ToolSpec[] = [
  // ---- read ----
  { name: "system_info", risk: "read", description: "Facts about this PC: disk space, memory, battery, CPU load, network, volume, date and time, running apps.", params: obj({ topic: oneOf("which facts", ["disk", "memory", "battery", "cpu", "network", "volume", "time", "running_apps", "all"]) }, ["topic"]) },
  { name: "list_windows", risk: "read", description: "Open windows: app, title, which screen, minimized or not, which one is in front.", params: obj({}) },
  { name: "find_apps", risk: "read", description: "Apps, websites and folders the launcher knows that match a name.", params: obj({ query: str("name or part of it") }, ["query"]) },
  { name: "find_files", risk: "read", description: "Files and folders whose names hold these words (Windows Search), newest first.", params: obj({ query: str("words from the file name") }, ["query"]) },
  { name: "read_file", risk: "read", description: "The text inside a document or text file found by find_files (start of it, cut to fit).", params: obj({ path: str("full path from find_files") }, ["path"]) },
  { name: "list_folder", risk: "read", description: "Names of the files and folders in a folder, newest first: desktop, downloads, documents, pictures, music, videos, or a full path from find_files of a folder inside one of them. Lists only inside those six folders.", params: obj({ folder: named("desktop, downloads, documents, pictures, music, videos, or a full folder path") }, ["folder"]) },
  { name: "read_screen", risk: "read", description: "The named buttons, links, fields and text in the front window (or a window by title).", params: obj({ window: str("window title words; empty for the front window") }) },
  // ---- undoable ----
  { name: "open", risk: "undoable", description: "Open an app, website, folder or file by name (as the launcher would), optionally on a screen number.", params: obj({ what: str("name as the user said it"), screen: int("screen number", 1, 9) }, ["what"]) },
  { name: "focus_window", risk: "undoable", description: "Bring an open window to the front, named by its app or title words.", params: obj({ window: named("app name or title words") }, ["window"]) },
  { name: "click", risk: "undoable", description: "Click a named thing in the front window (risky names still ask for confirm).", params: obj({ target: str("the thing's name"), button: oneOf("button", ["left", "right", "double"]) }, ["target"]) },
  { name: "type_text", risk: "undoable", description: "Type text into the front window, where the cursor is.", params: obj({ text: str("text to type") }, ["text"]) },
  { name: "press_keys", risk: "undoable", description: "Press a key or shortcut from the allowed list (enter, ctrl+s, alt+tab...).", params: obj({ keys: str("one allowed key chord") }, ["keys"]) },
  { name: "scroll", risk: "undoable", description: "Scroll the front window.", params: obj({ direction: oneOf("direction", ["up", "down"]), amount: oneOf("how far", ["little", "normal", "lot", "top", "bottom"]) }, ["direction"]) },
  { name: "window_action", risk: "undoable", description: "Minimize, maximize, restore, snap or move the front window (move needs a screen).", params: obj({ action: oneOf("action", ["minimize", "maximize", "restore", "snapLeft", "snapRight", "move"]), screen: int("screen number for move", 1, 9) }, ["action"]) },
  { name: "make_folder", risk: "undoable", description: "Make a new, empty folder in desktop, downloads, documents, pictures, music or videos.", params: obj({ name: named("the new folder's name"), place: oneOf("where", KNOWN_FOLDERS) }, ["name", "place"]) },
  { name: "set_volume", risk: "undoable", description: "Set the system volume (0-100) or mute/unmute.", params: obj({ level: int("volume percent", 0, 100), mute: { type: "boolean" } }) },
  { name: "set_brightness", risk: "undoable", description: "Set screen brightness (0-100) where Windows allows it.", params: obj({ level: int("brightness percent", 0, 100) }, ["level"]) },
  { name: "set_theme", risk: "undoable", description: "Switch Windows between dark and light mode.", params: obj({ mode: oneOf("mode", ["dark", "light"]) }, ["mode"]) },
  // ---- permanent (always "confirm") ----
  { name: "close_window", risk: "permanent", description: "Close one window named by its app or title words (it may have unsaved work). Not for \"close this window\" (a voice command does that) or a browser tab (press ctrl+w).", params: obj({ window: named("app name or title words") }, ["window"]) },
  { name: "delete_to_recycle_bin", risk: "permanent", description: "Move a file or folder found by find_files to the Recycle Bin.", params: obj({ path: str("full path from find_files") }, ["path"]) },
  { name: "move_file", risk: "permanent", description: "Move or rename a file or folder found by find_files.", params: obj({ path: str("full path from find_files"), to: str("new full path") }, ["path", "to"]) },
  { name: "run_command", risk: "permanent", description: "Run a PowerShell command as the user (never as administrator) when no other tool fits. Shown to the user first.", params: obj({ command: str("the exact PowerShell command"), why: str("one line: what it does") }, ["command", "why"]) },
  // ---- the end of a request ----
  { name: "answer", risk: "read", description: "Finish: say this to the user (the answer to a question, or what was done).", params: obj({ text: str("short plain sentence") }, ["text"]) },
];

export function toolByName(name: string): ToolSpec | undefined {
  return TOOLS.find((t) => t.name === name);
}

/** Whether a call of this tool must wait for the user's "confirm". Unknown tools count as needing it. */
export function needsConfirm(name: string): boolean {
  return (toolByName(name)?.risk ?? "permanent") === "permanent";
}
