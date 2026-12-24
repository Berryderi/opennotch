// The PC agent's undoable tools, for real:
// open, switch, click, type, keys, scroll and window moves run as one step each through the voice session's own
// Executor, so every guard that exists for spoken commands applies unchanged (risky clicks ask, typed text and keys
// are checked, no admin windows, no password boxes, clicks bound to the scanned window). Volume, brightness and dark
// mode go through the control helper and answer what Windows reports after the change. Folders: list_folder and
// make_folder, inside the user's own folders only.
// Logs: the tool's name, whether it worked and how long it took; never an argument or anything read.
import { lstat, realpath } from "node:fs/promises";
import { lstat as lstatOne, mkdir, readdir } from "node:fs/promises";
import { folderName, folderWord, relativePathReason, userPath, MAX_AGENT_PATH, USER_FOLDER_NAMES, type InsidePath, type UserFolderName, type UserFolders } from "../core/agent/actPaths";
import { actDoneText, actStep, ACT_STEP_TOOLS, refusalForModel, type ActStepTool } from "../core/agent/actSteps";
import { folderNameProblem, formatFolder, knownFolder, listTarget, type FolderItem } from "../core/agent/folders";
import { commandOpenRefusal, inputRefusal } from "../core/agent/actWindows";
import { capText, checkArgs, type ToolResult, type ToolRunner } from "../core/agent/readTools";
import { toolByName } from "../core/agent/tools";
import type { ToolCall } from "../core/agent/loop";
import { putText, sendNeedsConfirm } from "../core/agent/sends";
import { isFullPath, openablePath } from "../core/control/files";
import { listedPaths } from "../core/agent/followUp";
import type { Executor } from "../core/control/executor";
import type { ControlHelper, ControlHelperPort, ThemeFacts, ThemeMode, WindowInfo } from "../core/control/helper";
import type { ScreenInfo } from "../core/control/screens";
import type { Step } from "../core/control/steps";
import { HelperError } from "../core/helperClient";
import type { Logger } from "../core/log";

/** What the undoable tools need from the voice session's control helper (ControlHelper has all of it). */
export type AgentActHelper = Pick<ControlHelperPort, "windows"> & Pick<ControlHelper, "setVolume" | "brightness" | "theme">;

export interface AgentActDeps {
  /** The voice session's executor: the very one spoken commands run through. */
  executor: Pick<Executor, "run">;
  helper: AgentActHelper;
  screens: () => ScreenInfo[];
  /** Where the user's Desktop, Documents, Downloads, Pictures, Music and Videos folders are (list_folder, make_folder). */
  folders: () => UserFolders;
  log: Logger;
  /** For open by path: what is at a path, not following a link. */
  pathKind?: (path: string) => Promise<"file" | "folder" | "link" | null>;
  /** The path with every junction and link resolved, or null. */
  realPath?: (path: string) => Promise<string | null>;
  /** For timings. */
  nowMs?: () => number;
}

const SETTING_TOOLS = ["set_volume", "set_brightness", "set_theme"] as const;
type SettingTool = (typeof SETTING_TOOLS)[number];
const FOLDER_TOOLS = ["list_folder", "make_folder"] as const;
type FolderTool = (typeof FOLDER_TOOLS)[number];
/** Every tool this runner runs. */
export const ACT_TOOL_NAMES = [...ACT_STEP_TOOLS, ...SETTING_TOOLS, ...FOLDER_TOOLS] as const;
export type ActToolName = (typeof ACT_TOOL_NAMES)[number];
/** For the driver's slots (tools.ts' risk classes): list_folder is a read that shares the folder rules with make_folder. */
export const ACT_READ_TOOLS = ["list_folder"] as const;
export const ACT_UNDOABLE_TOOLS = ACT_TOOL_NAMES.filter((n) => n !== "list_folder");

const isActTool = (name: string): name is ActToolName => (ACT_TOOL_NAMES as readonly string[]).includes(name);
const isStepTool = (name: ActToolName): name is ActStepTool => (ACT_STEP_TOOLS as readonly string[]).includes(name);
const isFolderTool = (name: ActToolName): name is FolderTool => (FOLDER_TOOLS as readonly string[]).includes(name);

/** A refusal the model can act on, from a check on the way. */
class Refusal extends Error {}

/** The volume Windows reports may be a point off what was asked (it keeps a fraction): that counts as the same. */
const VOLUME_SLACK = 1;

/** The window the owner confirmed a send for: its handle and title as the confirm showed them. */
export interface ConfirmedWindow {
  hwnd: number;
  title: string;
}

/**
 * The act runner; the driver's call at the start of each agent request (it clears the window pin); and the driver's
 * call after the owner said yes to a send (a key or click sends.ts flags): that call, and only it, may send to that
 * window, once.
 */
export type AgentActRunner = ToolRunner & {
  /** `earlier`: the results of the request a follow-up answer continues. */
  newRequest(earlier?: readonly { name: string; result: string }[]): void;
  confirmedWindow(call: ToolCall, win: ConfirmedWindow): void;
  /** A tool's result, for the paths open may then take. */
  listed(name: string, result: string): void;
};

/** Why open turned a path down: the same words whatever was wrong, with what to do instead. */
export const PATH_NOT_LISTED = "That path wasn't opened: open takes a full path only as find_files or list_folder returned it in this request, to a file or folder that is not a link. Call find_files first.";

/** Why a send was refused at the executor's read (follow-up 4.3). */
const SEND_WINDOW_CHANGED = "The window in front changed after it was checked, so nothing was sent: look again first (list_windows).";

/** The same key the driver uses for a call: the name and the arguments exactly as the model gave them. */
const callKey = (name: string, args: unknown): string => JSON.stringify([name, args]);

/** Steps that act on whatever window is in front: they need the pin to hold. */
const PINNED_OPS: ReadonlySet<Step["op"]> = new Set(["type", "press", "click", "scroll"]);
/** The pin when the window list could not be read after a call: no window matches it, so focus_window comes first. */
const UNKNOWN_PIN = -1;

export function agentActTools(deps: AgentActDeps): AgentActRunner {
  const nowMs = deps.nowMs ?? Date.now;
  const windows = (): Promise<WindowInfo[] | null> => deps.helper.windows().catch(() => null);
  /**
   * The window in front at the end of this runner's previous step call in the current request (null: none yet).
   * Each agent call is its own executor run, so the executor's own "same window" rule can't tie one call to the next;
   * this does. A step that changes the front window (focus_window, open, window_action, a click that opens a dialog)
   * moves the pin with it; anything else coming to the front in between stops text, keys, clicks and scrolls.
   */
  let pin: number | null = null;
  /** The window the owner just confirmed a send for, with the call it was for (one use). */
  let confirmed: (ConfirmedWindow & { key: string }) | null = null;
  /** The calls this request sent to the executor that put text in a window (typing, a paste): Enter in a browser after them is a send (sends.ts). */
  let typed: ToolCall[] = [];

  /** The paths find_files and list_folder returned in this request: lower case to as returned. */
  const paths = new Map<string, string>();
  const listed = (name: string, result: string): void => {
    for (const p of listedPaths({ name, result })) paths.set(p.toLowerCase(), p);
  };
  const pathKind =
    deps.pathKind ??
    (async (p: string) => {
      const st = await lstatOne(p).catch(() => null);
      return !st ? null : st.isSymbolicLink() ? "link" : st.isDirectory() ? "folder" : st.isFile() ? "file" : null;
    });
  const realPath = deps.realPath ?? ((p: string) => realpath(p).catch(() => null));

  /**
   * open with a full path: only one the agent's own search returned, so words read out of a file or a page, or made up
   * by the model, open nothing. Then it must be openable, there, no link, and reached through no junction.
   */
  const openByPath = async (asked: string, screen: unknown): Promise<ReturnType<typeof actStep>> => {
    const made = actStep("open", { what: "file", screen });
    if (!made.ok || made.step.op !== "open") return made;
    const refused = { ok: false as const, reason: PATH_NOT_LISTED };
    // What is checked and opened is the returned spelling, not the model's.
    const path = paths.get(asked.toLowerCase());
    if (path === undefined || path.length > MAX_AGENT_PATH) return refused;
    const kind = await pathKind(path);
    if (kind === null || kind === "link" || !openablePath(path, kind === "folder")) return refused;
    // A junction anywhere on the way would send the open somewhere else.
    if ((await realPath(path))?.replace(/\\+$/, "").toLowerCase() !== path.replace(/\\+$/, "").toLowerCase()) return refused;
    return { ok: true, step: { ...made.step, what: path, file: { folder: kind === "folder" } } };
  };

  const step = async (name: ActStepTool, args: Record<string, unknown>, allowed: ConfirmedWindow | null): Promise<string> => {
    const path = name === "open" && typeof args.what === "string" && isFullPath(args.what.trim()) ? args.what.trim() : null;
    const made = path === null ? actStep(name, args) : await openByPath(path, args.screen);
    if (!made.ok) throw new Refusal(made.reason);
    // A full path opens only a document, a picture, media or a folder (openablePath), whatever words are in it.
    if (made.step.op === "open" && !made.step.file) {
      const refused = commandOpenRefusal(made.step.what);
      if (refused) throw new Refusal(refused);
    }
    const before = await windows();
    if (PINNED_OPS.has(made.step.op) && pin !== null && before?.find((w) => w.foreground)?.hwnd !== pin) {
      throw new Refusal("The window in front changed since the last step: call focus_window first.");
    }
    if (made.step.op === "type" || made.step.op === "press" || made.step.op === "click") {
      // Text, keys and clicks go to the window in front: it must be readable, and not one that runs commands (a
      // right-click pastes in a classic console, and a pasted line break runs it). Scrolling stays allowed.
      const front = before?.find((w) => w.foreground);
      if (!front) throw new Refusal("The window in front can't be read, so nothing was typed, pressed or clicked. list_windows shows what is open.");
      const refused = inputRefusal(front, made.step.op === "press" ? made.step.keys : made.step.op);
      if (refused) throw new Refusal(refused);
    }
    // The same rule again inside the executor, on the window it is about to send to: closes the gap between the
    // read above and the executor's own read.
    // And the send rule, on that same window (follow-up 4.3): the driver decided "no confirm" (or got a yes) from an
    // earlier read, and on the first call of a request there is no pin, so another window could have come to the
    // front since. A key or click that would send there goes only to the window the owner confirmed for this call.
    const sending: ToolCall = { name, args };
    let sendRefused = false;
    const sendAllowed = (w: WindowInfo): boolean =>
      !sendNeedsConfirm(sending, { process: w.process, title: w.title }, "", typed) || (allowed !== null && w.hwnd === allowed.hwnd && w.title === allowed.title);
    const inputGuard = (w: WindowInfo | null, input: string): boolean => {
      if (w === null || inputRefusal(w, input) !== null) return false;
      if (sendAllowed(w)) return true;
      sendRefused = true;
      return false;
    };
    if (putText(sending)) typed.push(sending);
    const outcome = await deps.executor.run([made.step], { source: "agent", inputGuard });
    const after = await windows();
    pin = after ? (after.find((w) => w.foreground)?.hwnd ?? UNKNOWN_PIN) : UNKNOWN_PIN;
    if (!outcome.ok) throw new Refusal(sendRefused ? SEND_WINDOW_CHANGED : refusalForModel(outcome.reason));
    return actDoneText(made.step, before, after, deps.screens());
  };

  /** window_action on a named window: focus_window first, then the action, each its own guarded step (a refused focus stops it). */
  const stepTool = async (name: ActStepTool, args: Record<string, unknown>, allowed: ConfirmedWindow | null): Promise<string> => {
    if (name !== "window_action" || typeof args.window !== "string") return step(name, args, allowed);
    const { window, ...action } = args;
    const focused = await step("focus_window", { window }, null);
    return `${focused} ${await step(name, action, null)}`;
  };

  const setting = async (name: SettingTool, args: Record<string, unknown>): Promise<string> => {
    switch (name) {
      case "set_volume": {
        const level = (args.level as number | undefined) ?? null;
        const mute = (args.mute as boolean | undefined) ?? null;
        if (level === null && mute === null) throw new Refusal('set_volume needs "level" or "mute".');
        const now = await deps.helper.setVolume(level, mute);
        if (!now) throw new Refusal("There are no speakers or headphones to set.");
        if (level !== null && Math.abs(now.level - level) > VOLUME_SLACK) return `Asked for ${level}%; Windows reports the volume at ${now.level}%.`;
        return `Volume is now ${now.level}%${now.muted ? ", muted" : ""}.`;
      }
      case "set_brightness": {
        const now = await deps.helper.brightness(args.level as number);
        if (now === null) return "This screen can't be dimmed from Windows (desktop monitors usually can't): its own buttons change it.";
        return `Brightness is now ${now}%.`;
      }
      case "set_theme":
        return themeText(args.mode as ThemeMode, await deps.helper.theme(args.mode as ThemeMode));
    }
  };

  /** An existing folder inside one of the user's folders, no link or junction on the way (this runner's own rule). */
  const existingFolder = async (raw: string): Promise<InsidePath> => {
    const folders = deps.folders();
    const checked = userPath(raw, folders, { root: "allow" });
    if (!checked.ok) throw new Refusal(checked.reason);
    const disk = await checkOnDisk(checked.at, "exists");
    if (!disk.ok) throw new Refusal(disk.reason);
    if (!disk.folder) throw new Refusal("That is a file, not a folder.");
    return checked.at;
  };

  /** list_folder { folder }: folders.ts decides what may be named, then the user-folder rule and the disk checks. */
  const listFolder = async (folder: string): Promise<string> => {
    const target = listTarget(folder);
    if (!target.ok) throw new Refusal(target.reason);
    const where = await existingFolder("known" in target ? deps.folders()[target.known] : target.path);
    const entries = await readdir(where.path, { withFileTypes: true });
    const items: FolderItem[] = await Promise.all(
      entries.map(async (e) => {
        const st = await lstatOne(`${where.path}\\${e.name}`).catch(() => null);
        // A link is named as one and never followed (its own date, not its target's).
        const name = e.isSymbolicLink() ? `${e.name} (link, not followed)` : e.name;
        return { name, folder: !e.isSymbolicLink() && e.isDirectory(), modified: st ? st.mtime.toISOString() : "" };
      }),
    );
    return formatFolder(where.path, items);
  };

  /** make_folder { name, place }: folders.ts' name rule, then this runner's own name and path rules. */
  const makeFolder = async (rawName: string, place: string): Promise<string> => {
    const known = knownFolder(place);
    if (!known) throw new Refusal("make_folder: place is one of desktop, downloads, documents, pictures, music, videos.");
    const problem = folderNameProblem(rawName);
    if (problem) throw new Refusal(problem);
    const named = folderName(rawName);
    if (!named.ok) throw new Refusal(named.reason);
    const where = await existingFolder(deps.folders()[known]);
    const target = userPath(`${where.path}\\${named.name}`, deps.folders());
    if (!target.ok) throw new Refusal(target.reason);
    const disk = await checkOnDisk(target.at, "absent");
    if (!disk.ok) throw new Refusal(disk.reason);
    // Not recursive: the parent was checked, and a name that appeared meanwhile fails (EEXIST) instead of being reused.
    await mkdir(target.at.path).catch((err: unknown) => {
      throw new Refusal((err as { code?: unknown }).code === "EEXIST" ? "Something with that name is already there: nothing is ever replaced." : "Windows refused to make that folder.");
    });
    const made = await lstatOne(target.at.path).catch(() => null);
    if (!made?.isDirectory()) throw new Refusal("Windows said it was done, but the folder is not there.");
    return `Made the folder "${named.name}" in ${folderWord(known)}.`;
  };

  const folderTool = (name: FolderTool, args: Record<string, unknown>): Promise<string> =>
    name === "list_folder" ? listFolder(args.folder as string) : makeFolder(args.name as string, args.place as string);

  const run = async (name: string, raw: unknown): Promise<ToolResult> => {
    const started = nowMs();
    // A confirmed window counts for the very next call, and only when it is the call it was confirmed for.
    const allowed = confirmed !== null && confirmed.key === callKey(name, raw) ? { hwnd: confirmed.hwnd, title: confirmed.title } : null;
    confirmed = null;
    let result: ToolResult;
    if (!isActTool(name)) {
      result = { ok: false, reason: toolByName(name) ? `${name} is not an undoable tool.` : "There is no tool by that name." };
    } else {
      const spec = toolByName(name);
      const checked = spec ? checkArgs(spec, raw) : { ok: false as const, reason: "There is no tool by that name." };
      if (!checked.ok) result = checked;
      else {
        try {
          const text = isStepTool(name) ? await stepTool(name, checked.args, allowed) : isFolderTool(name) ? await folderTool(name, checked.args) : await setting(name, checked.args);
          result = { ok: true, text: capText(text) };
        } catch (err) {
          result = { ok: false, reason: failureReason(err) };
          if (!(err instanceof Refusal)) deps.log.warn("agent_act_failed", { tool: name, error: errorKind(err) });
        }
      }
    }
    // The tool's name only when it is one of ours: an unknown name is the model's own text.
    deps.log.info("agent_act", { tool: isActTool(name) ? name : "unknown", ok: result.ok, ms: nowMs() - started });
    return result;
  };
  return Object.assign(run, {
    listed,
    newRequest: (earlier: readonly { name: string; result: string }[] = []): void => {
      paths.clear();
      for (const e of earlier) listed(e.name, e.result);
      pin = null;
      confirmed = null;
      typed = [];
    },
    confirmedWindow: (call: ToolCall, win: ConfirmedWindow): void => {
      confirmed = { key: callKey(call.name, call.args), hwnd: win.hwnd, title: win.title };
    },
  });
}

const MODE_WORDS = (t: ThemeFacts): string => `apps ${t.apps}, taskbar and Start ${t.system}`;

function themeText(asked: ThemeMode, now: ThemeFacts): string {
  if (now.apps === asked && now.system === asked) return `Windows is now in ${asked} mode.`;
  return `Asked for ${asked} mode; Windows reports ${MODE_WORDS(now)}.`;
}

// ---------- paths on disk ----------

type DiskCheck = { ok: true; folder: boolean } | { ok: false; reason: string };
const LINK = "The path goes through a link or junction: links are not followed.";

/**
 * The disk half of the path rules, for a path that passed userPath: the user's folder exists; no part below it is a
 * link or junction; every part but the last is a folder; the last exists (`exists`) or does not (`absent`: a new
 * name); and the real path of the deepest existing part is the folder's real path plus the parts given, which also
 * catches a link anywhere and an 8.3 name. Small race: a part could be swapped for a link between this check and the
 * action (milliseconds, after the owner's confirm); the helper refuses a link at the action itself too.
 */
export async function checkOnDisk(at: InsidePath, want: "exists" | "absent"): Promise<DiskCheck> {
  const realRoot = await realpath(at.root).catch(() => null);
  const rootStat = await lstat(at.root).catch(() => null);
  if (!realRoot || !rootStat?.isDirectory()) return { ok: false, reason: `Your ${folderWord(at.folder)} folder can't be found.` };
  let folder = true;
  let cur = at.root;
  let checked = 0;
  for (let i = 0; i < at.parts.length; i += 1) {
    cur = `${cur}\\${at.parts[i]}`;
    const last = i === at.parts.length - 1;
    const st = await lstat(cur).catch(() => null);
    if (!st) {
      if (last && want === "absent") break;
      return { ok: false, reason: last ? "No such file or folder." : "No such folder on the way to that path." };
    }
    if (st.isSymbolicLink()) return { ok: false, reason: LINK };
    if (last) {
      if (want === "absent") return { ok: false, reason: "Something with that name is already there: nothing is ever replaced." };
      folder = st.isDirectory();
    } else if (!st.isDirectory()) {
      return { ok: false, reason: "Part of that path is a file, not a folder." };
    }
    checked = i + 1;
  }
  const existing = [at.root, ...at.parts.slice(0, checked)].join("\\");
  const real = await realpath(existing).catch(() => null);
  const expected = [realRoot, ...at.parts.slice(0, checked)].join("\\");
  if (!real || real.toLowerCase() !== expected.toLowerCase()) return { ok: false, reason: LINK };
  return { ok: true, folder };
}

/**
 * relativePathReason with each user folder's subfolder names read from disk (links and junctions left out, a folder
 * that can't be read lists nothing); null for a full path, which the caller checks as before.
 */
export async function relativeRefusal(raw: unknown, folders: UserFolders, opts: { root?: "allow" | "refuse" } = {}): Promise<string | null> {
  if (relativePathReason(raw, folders, {}, opts) === null) return null;
  const names = async (f: UserFolderName): Promise<string[]> =>
    readdir(folders[f], { withFileTypes: true }).then(
      (entries) => entries.filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name),
      () => [],
    );
  const inside = Object.fromEntries(await Promise.all(USER_FOLDER_NAMES.map(async (f) => [f, await names(f)] as const)));
  return relativePathReason(raw, folders, inside, opts);
}

/** What went wrong, for the model. */
export function failureReason(err: unknown): string {
  if (err instanceof Refusal) return err.message;
  if (err instanceof HelperError) {
    switch (err.reason) {
      case "timeout":
        return "The PC took too long to answer.";
      case "elevated":
        return "That is an admin window: it can't be controlled.";
      case "gone":
        return "That window has closed.";
      case "exited":
      case "stopped":
        return "Voice control's PC helper is not running.";
      default:
        return "Windows refused that.";
    }
  }
  return "Couldn't do that.";
}

/** A word safe to log: never an error's message, which can hold a path or a title. */
export function errorKind(err: unknown): string {
  if (err instanceof HelperError) return err.reason;
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z_]{1,32}$/.test(code) ? code : "error";
}
