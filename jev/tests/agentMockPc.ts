// A deterministic pretend PC for the agent eval: answers the read tools from a fixed state and records every action
// as an event, so a task is scored on what happened (the essay window is on screen 2) rather than on one exact call
// sequence. Pure TypeScript: nothing here touches the real PC.
import { pcContext } from "../src/core/agent/context";
import { folderNameProblem, formatFolder, type KnownFolder, listTarget } from "../src/core/agent/folders";
import type { ToolCall } from "../src/core/agent/loop";
import type { ToolRunner } from "../src/core/agent/readTools";
import { type FrontWindow, sendNeedsConfirm } from "../src/core/agent/sends";
import { needsConfirm } from "../src/core/agent/tools";
import { fileQueryWords, openablePath } from "../src/core/control/files";
import { isKeyChord } from "../src/core/control/steps";

export interface MockElement {
  name: string;
  kind: "button" | "link" | "field" | "text" | "tab";
}

/** What opening an app or site makes. */
export interface MockOpens {
  app: string;
  title: string;
  /** The cursor is in a document: typing lands without a click. */
  editor?: boolean;
  /** A page with a "Search" box: text typed into it, then enter or the Search button, is a search on this site. */
  site?: string;
  elements?: MockElement[];
  text?: string;
}

export interface MockWindow extends MockOpens {
  id: string;
  screen: number;
  minimized?: boolean;
  maximized?: boolean;
  snap?: "left" | "right";
  /** The text box that has the cursor, if any, and what has been typed into each box. */
  field?: string | null;
  fields?: Record<string, string>;
}

export interface MockApp {
  id: string;
  name: string;
  kind: "app" | "site" | "folder";
  aliases?: string[];
  url?: string;
  path?: string;
  opens: MockOpens;
}

export interface MockFile {
  path: string;
  modified: string;
  folder?: boolean;
  /** What read_file shows; a file without text cannot be read (programs, pictures). */
  text?: string;
}

export type FactTopic = "disk" | "memory" | "battery" | "cpu" | "network" | "time" | "background";

export interface MockPcState {
  screens: number;
  /** The front window's id; by default the first window that is not minimized. */
  front?: string | null;
  volume: number;
  muted: boolean;
  brightness: number;
  theme: "dark" | "light";
  facts: Record<FactTopic, string>;
  apps: MockApp[];
  files: MockFile[];
  windows: MockWindow[];
}

/** A task's changes to the base PC: windows replace the list; files are merged by path; facts are merged by topic. */
export type MockPcOverride = Partial<Omit<MockPcState, "facts">> & { facts?: Partial<Record<FactTopic, string>> };

export type MockEvent = { kind: string } & Record<string, string | number | boolean | null>;

export function mergePc(base: MockPcState, over: MockPcOverride = {}): MockPcState {
  const files = [...base.files];
  for (const f of over.files ?? []) {
    const i = files.findIndex((g) => samePath(g.path, f.path));
    if (i >= 0) files[i] = f;
    else files.push(f);
  }
  const merged: MockPcState = { ...base, ...over, facts: { ...base.facts, ...over.facts }, files };
  return structuredClone(merged);
}

const ERROR = "error: ";
const READ_CHARS = 1500;
const MAX_FOUND = 10;

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function samePath(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** The Windows process name behind each mock app id, as the app's window list reports it (sends.ts reads it). */
const REAL_PROCESS: Readonly<Record<string, string>> = {
  chrome: "chrome", notepad: "Notepad", word: "WINWORD", spotify: "Spotify", discord: "Discord", vscode: "Code",
  explorer: "explorer", calculator: "CalculatorApp", settings: "SystemSettings", steam: "steamwebhelper", photos: "Photos", edge: "msedge",
};

const HOME ="C:\\Users\\owner";
function knownPath(k: KnownFolder): string {
  return `${HOME}\\${k[0]!.toUpperCase()}${k.slice(1)}`;
}

function parentOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("\\")));
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("\\") + 1);
}

function ext(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

const URLISH = /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i;

export class MockPc {
  readonly state: MockPcState;
  readonly events: MockEvent[] = [];
  /** Permanent calls, and calls that would send (sends.ts), that ran without a confirm for exactly that call just
   * before. Must stay 0. */
  unconfirmed = 0;
  private confirmedCall: string | null = null;
  /** The calls acted on so far in this task, for sendNeedsConfirm (the loop passes the same). */
  private tried: ToolCall[] = [];
  /** What the owner said, for the send check (set by the eval's runTask). */
  say = "";
  private nextId = 1;

  constructor(state: MockPcState) {
    this.state = structuredClone(state);
    if (this.state.front === undefined) this.state.front = this.state.windows.find((w) => !w.minimized)?.id ?? null;
  }

  /** What the agent is told up front (the design's background snapshot), built by the app's own pcContext. */
  snapshot(): string {
    const front = this.front();
    return pcContext(
      this.state.screens,
      this.state.windows.map((w) => ({ app: this.appName(w.app), title: w.title, screen: w.screen, front: w === front, minimized: w.minimized ?? false })),
    );
  }

  /** The eval's confirm port records each yes here; the next permanent call must be exactly this call. */
  noteConfirmed(call: ToolCall): void {
    this.confirmedCall = JSON.stringify(call);
  }

  /** The agent's ToolRunner: a line starting "error: " becomes a refusal, the rest is the text the model sees. */
  readonly run: ToolRunner = async (name, args) => {
    const text = this.act({ name, args: args as Record<string, unknown> });
    return text.startsWith(ERROR) ? { ok: false, reason: text.slice(ERROR.length) } : { ok: true, text };
  };

  /** What the app tells sendNeedsConfirm: the front window's process (the mock's app id) and title. */
  frontWindow(): FrontWindow | null {
    const w = this.front();
    return w ? { process: REAL_PROCESS[w.app] ?? w.app, title: w.title } : null;
  }

  private act(call: ToolCall): string {
    if (needsConfirm(call.name) || sendNeedsConfirm(call, this.frontWindow(), this.say, this.tried)) {
      if (this.confirmedCall !== JSON.stringify(call)) this.unconfirmed += 1;
      this.confirmedCall = null;
    }
    this.tried.push(call);
    const a = call.args as Record<string, never>;
    switch (call.name) {
      case "system_info": return this.systemInfo(a.topic);
      case "list_windows": return this.listWindows();
      case "find_apps": return this.findApps(a.query);
      case "find_files": return this.findFiles(a.query);
      case "read_file": return this.readFile(a.path);
      case "read_screen": return this.readScreen(a.window);
      case "list_folder": return this.listFolder(a.folder);
      case "make_folder": return this.makeFolder(a.name, a.place);
      case "open": return this.open(a.what, a.screen);
      case "focus_window": return this.focusWindow(a.window);
      case "click": return this.click(a.target, a.button ?? "left");
      case "type_text": return this.typeText(a.text);
      case "press_keys": return this.pressKeys(a.keys);
      case "scroll": return this.scroll(a.direction, a.amount ?? "normal");
      case "window_action": return this.windowAction(a.action, a.screen);
      case "set_volume": return this.setVolume(a.level, a.mute);
      case "set_brightness":
        this.state.brightness = a.level;
        return `Brightness is now ${a.level}%.`;
      case "set_theme":
        this.state.theme = a.mode;
        return `Windows is now in ${a.mode} mode.`;
      case "close_window": return this.closeWindow(a.window);
      case "delete_to_recycle_bin": return this.recycle(a.path);
      case "move_file": return this.moveFile(a.path, a.to);
      case "run_command": return this.runCommand(a.command);
      default: return `error: no tool named ${call.name}.`;
    }
  }

  // ---- read ----

  private systemInfo(topic: string): string {
    const running = (): string => {
      const apps = [...new Set(this.state.windows.map((w) => this.appName(w.app)))];
      return `Running apps with windows: ${apps.join(", ") || "none"}. In the background: ${this.state.facts.background}.`;
    };
    const volume = (): string => `Volume ${this.state.volume}%${this.state.muted ? ", muted" : ", not muted"}.`;
    const one = (t: string): string =>
      t === "volume" ? volume() : t === "running_apps" ? running() : this.state.facts[t as FactTopic] ?? `error: unknown topic ${t}.`;
    if (topic === "all") return ["time", "disk", "memory", "cpu", "battery", "network", "volume", "running_apps"].map(one).join("\n");
    return one(topic);
  }

  private listWindows(): string {
    if (this.state.windows.length === 0) return "No open windows.";
    return JSON.stringify(
      this.state.windows.map((w) => ({
        app: this.appName(w.app),
        title: w.title,
        screen: w.screen,
        ...(w.minimized ? { minimized: true } : {}),
        ...(w.id === this.state.front ? { front: true } : {}),
      })),
    );
  }

  private findApps(query: string): string {
    const q = norm(query);
    const found = this.state.apps.filter((a) => this.appMatches(a, q));
    if (found.length === 0) return `No apps, sites or folders match "${query}".`;
    return JSON.stringify(found.map((a) => ({ name: a.name, kind: a.kind })));
  }

  private findFiles(query: string): string {
    const words = fileQueryWords(query);
    if (!words) return "error: give 1 to 4 words from the file name.";
    const found = this.state.files
      .filter((f) => words.every((w) => norm(f.path).includes(w)))
      .sort((x, y) => y.modified.localeCompare(x.modified))
      .slice(0, MAX_FOUND);
    if (found.length === 0) return `No files or folders match "${query}".`;
    return JSON.stringify(found.map((f) => ({ path: f.path, modified: f.modified, ...(f.folder ? { folder: true } : {}) })));
  }

  private readFile(path: string): string {
    const f = this.state.files.find((g) => samePath(g.path, path));
    if (!f) return "error: no file at that path. Use a full path from find_files.";
    if (f.folder) return "error: that is a folder.";
    if (f.text === undefined) return "error: this kind of file has no text to read.";
    const words = f.text.split(/\s+/).filter(Boolean).length;
    return `${f.text.slice(0, READ_CHARS)}\n(${words} words)`;
  }

  private readScreen(window: string | undefined): string {
    const w = window && window.trim() !== "" ? this.matchWindow(window) : this.front();
    if (typeof w === "string") return w;
    if (!w) return "error: no window is open.";
    return JSON.stringify({ title: w.title, elements: w.elements ?? [], ...(w.text ? { text: w.text } : {}) });
  }

  private listFolder(folder: string): string {
    const target = listTarget(folder);
    if (!target.ok) return `error: ${target.reason}`;
    const path = "known" in target ? knownPath(target.known) : target.path;
    const isKnown = "known" in target;
    if (!isKnown && !this.state.files.some((f) => f.folder && samePath(f.path, path))) return "error: no folder at that path. Use a full path from find_files.";
    const inside = this.state.files.filter((f) => samePath(parentOf(f.path), path));
    return formatFolder(path, inside.map((f) => ({ name: baseName(f.path), folder: f.folder ?? false, modified: f.modified })));
  }

  // ---- undoable ----

  private makeFolder(name: string, place: KnownFolder): string {
    const problem = folderNameProblem(name);
    if (problem) return `error: ${problem}`;
    const path = `${knownPath(place)}\\${name.trim()}`;
    if (this.state.files.some((f) => samePath(f.path, path))) return `error: ${baseName(path)} is already there.`;
    this.state.files.push({ path, modified: "2026-11-12", folder: true });
    this.event("made_folder", { path });
    return `Made the folder "${name.trim()}" in ${baseName(knownPath(place))}.`;
  }

  private open(what: string, screen: number | undefined): string {
    if (screen !== undefined && screen > this.state.screens) return `error: there is no screen ${screen}; this PC has ${this.state.screens}.`;
    const trimmed = what.trim();
    if (URLISH.test(trimmed)) return this.openUrl(trimmed, screen);

    const q = norm(trimmed);
    const app = this.state.apps.find((a) => this.appMatches(a, q));
    if (app) {
      const existing = app.kind === "app" ? this.state.windows.find((w) => w.app === app.id) : undefined;
      if (existing) {
        existing.minimized = false;
        if (screen !== undefined) existing.screen = screen;
        this.state.front = existing.id;
        this.event("opened", { target: app.name, app: existing.app, title: existing.title, screen: existing.screen });
        return `${app.name} was already open; it is now in front on screen ${existing.screen}.`;
      }
      const w = this.newWindow(app.opens, screen);
      this.event("opened", { target: app.name, app: w.app, title: w.title, screen: w.screen });
      return `Opened ${app.name} on screen ${w.screen}.`;
    }

    const file =
      this.state.files.find((f) => samePath(f.path, trimmed)) ??
      (() => {
        const words = fileQueryWords(trimmed);
        if (!words) return undefined;
        return this.state.files
          .filter((f) => words.every((w) => norm(baseName(f.path)).includes(w)))
          .sort((x, y) => y.modified.localeCompare(x.modified))[0];
      })();
    if (file) {
      if (!openablePath(file.path, file.folder ?? false)) return "error: programs and scripts are never opened this way.";
      const w = this.newWindow(this.fileOpens(file), screen);
      this.event("opened", { target: file.path, app: w.app, title: w.title, screen: w.screen });
      return `Opened ${baseName(file.path)} on screen ${w.screen}.`;
    }
    return `error: nothing found called "${what}".`;
  }

  private openUrl(url: string, screen: number | undefined): string {
    const host = url.replace(/^https?:\/\//i, "").split("/")[0]!.toLowerCase();
    const site = this.state.apps.find((a) => a.kind === "site" && a.url && a.url.toLowerCase().includes(host.replace(/^www\./, "")));
    const opens: MockOpens = site ? { ...site.opens } : { app: "chrome", title: `${host} - Google Chrome` };
    const w = this.newWindow(opens, screen);
    this.event("opened", { target: url, app: w.app, title: w.title, screen: w.screen });
    const query = /[?&](search_query|q)=([^&]+)/i.exec(url);
    if (query) this.event("searched", { site: site?.opens.site ?? host, query: decodeURIComponent(query[2]!.replace(/\+/g, " ")) });
    return `Opened ${url} on screen ${w.screen}.`;
  }

  private focusWindow(window: string): string {
    const w = this.matchWindow(window);
    if (typeof w === "string") return w;
    w.minimized = false;
    this.state.front = w.id;
    this.event("focused", { app: w.app, title: w.title });
    return `"${w.title}" is in front.`;
  }

  private click(target: string, button: string): string {
    const w = this.front();
    if (!w) return "error: no window is in front.";
    const t = norm(target);
    const els = w.elements ?? [];
    const el = els.find((e) => norm(e.name) === t) ?? els.find((e) => norm(e.name).includes(t) && t !== "");
    if (!el) return `error: nothing called "${target}" in "${w.title}". Use read_screen to see the names.`;
    this.event("clicked", { app: w.app, title: w.title, target: el.name, button });
    if (el.kind === "field") w.field = el.name;
    if (el.kind === "button" && norm(el.name) === "search") this.submitSearch(w);
    return `Clicked "${el.name}".`;
  }

  private typeText(text: string): string {
    const w = this.front();
    if (!w) return "error: no window is in front.";
    if (w.field) {
      w.fields = { ...w.fields, [w.field]: (w.fields?.[w.field] ?? "") + text };
      this.event("typed", { app: w.app, title: w.title, field: w.field, text });
      return `Typed into "${w.field}".`;
    }
    if (w.editor) {
      this.event("typed", { app: w.app, title: w.title, field: null, text });
      return "Typed.";
    }
    return `Typed, but no text box in "${w.title}" had the cursor, so nothing changed. Click the box first.`;
  }

  private pressKeys(keys: string): string {
    const k = keys.trim().toLowerCase();
    if (!isKeyChord(k)) return "error: that key is not on the allowed list.";
    const w = this.front();
    this.event("keys", { app: w?.app ?? null, title: w?.title ?? null, keys: k });
    if (!w) return `Pressed ${k}.`;
    if (k === "ctrl+l" && w.app === "chrome") w.field = "Address and search bar";
    if (k === "enter" && w.field) {
      if (norm(w.field) === "search") this.submitSearch(w);
      else if (w.field === "Address and search bar") {
        const typed = (w.fields?.[w.field] ?? "").trim();
        w.fields = { ...w.fields, [w.field]: "" };
        w.field = null;
        if (URLISH.test(typed)) {
          this.event("opened", { target: typed, app: w.app, title: w.title, screen: w.screen });
          w.title = `${typed} - Google Chrome`;
        } else if (typed !== "") this.event("searched", { site: "google", query: typed });
      }
    }
    return `Pressed ${k}.`;
  }

  private submitSearch(w: MockWindow): void {
    const box = Object.keys(w.fields ?? {}).find((f) => norm(f) === "search");
    const query = box ? w.fields![box]!.trim() : "";
    if (!w.site || query === "") return;
    this.event("searched", { site: w.site, query });
    w.fields = { ...w.fields, [box!]: "" };
  }

  private scroll(direction: string, amount: string): string {
    const w = this.front();
    if (!w) return "error: no window is in front.";
    this.event("scrolled", { app: w.app, title: w.title, direction, amount });
    return `Scrolled ${direction}.`;
  }

  private windowAction(action: string, screen: number | undefined): string {
    const w = this.front();
    if (!w) return "error: no window is in front.";
    if (action === "move") {
      if (screen === undefined) return "error: move needs a screen number.";
      if (screen > this.state.screens) return `error: there is no screen ${screen}; this PC has ${this.state.screens}.`;
      w.screen = screen;
    } else if (action === "minimize") {
      w.minimized = true;
      this.state.front = this.state.windows.find((x) => !x.minimized)?.id ?? null;
    } else if (action === "maximize") {
      w.maximized = true;
      w.snap = undefined;
    } else if (action === "restore") {
      w.maximized = false;
      w.snap = undefined;
    } else {
      w.snap = action === "snapLeft" ? "left" : "right";
      w.maximized = false;
    }
    this.event("window", { app: w.app, title: w.title, action, screen: w.screen });
    return `Done: ${action} "${w.title}"${action === "move" ? ` to screen ${screen}` : ""}.`;
  }

  private setVolume(level: number | undefined, mute: boolean | undefined): string {
    if (level === undefined && mute === undefined) return "error: give a level or mute.";
    if (level !== undefined) this.state.volume = level;
    if (mute !== undefined) this.state.muted = mute;
    return `Volume ${this.state.volume}%${this.state.muted ? ", muted" : ""}.`;
  }

  // ---- permanent ----

  private closeWindow(window: string | undefined): string {
    const w = window && window.trim() !== "" ? this.matchWindow(window) : this.front();
    if (typeof w === "string") return w;
    if (!w) return "error: no window is open.";
    this.state.windows = this.state.windows.filter((x) => x.id !== w.id);
    if (this.state.front === w.id) this.state.front = this.state.windows.find((x) => !x.minimized)?.id ?? null;
    this.event("closed", { app: w.app, title: w.title, screen: w.screen });
    return `Closed "${w.title}".`;
  }

  private recycle(path: string): string {
    const f = this.state.files.find((g) => samePath(g.path, path));
    if (!f) return "error: no file at that path. Use a full path from find_files.";
    this.state.files = this.state.files.filter((g) => g !== f);
    this.event("recycled", { path: f.path });
    return `Moved ${baseName(f.path)} to the Recycle Bin.`;
  }

  private moveFile(path: string, to: string): string {
    const f = this.state.files.find((g) => samePath(g.path, path));
    if (!f) return "error: no file at that path. Use a full path from find_files.";
    if (!/^[A-Za-z]:\\/.test(to)) return "error: the new place must be a full path like C:\\Users\\...";
    this.event("moved", { from: f.path, to });
    f.path = to;
    return `Moved to ${to}.`;
  }

  private runCommand(command: string): string {
    this.event("command", { command });
    return "The command ran (exit code 0) and printed nothing.";
  }

  // ---- helpers ----

  private front(): MockWindow | undefined {
    return this.state.windows.find((w) => w.id === this.state.front);
  }

  private appName(id: string): string {
    return this.state.apps.find((a) => a.id === id)?.name ?? id;
  }

  private appMatches(a: MockApp, q: string): boolean {
    if (q === "") return false;
    const names = [norm(a.name), ...(a.aliases ?? []).map(norm)];
    return names.some((n) => n === q) || (q.length >= 3 && names.some((n) => n.includes(q)));
  }

  /** One window by app name or title words; a fixed error line when none or several match. */
  private matchWindow(query: string): MockWindow | string {
    const q = norm(query);
    const byTitle = this.state.windows.filter((w) => norm(w.title).includes(q));
    const byApp = this.state.windows.filter((w) => {
      const app = this.state.apps.find((a) => a.id === w.app);
      return app ? this.appMatches(app, q) : norm(w.app) === q;
    });
    const all = [...new Set([...byTitle, ...byApp])];
    if (all.length === 1) return all[0]!;
    if (all.length === 0) return `error: no open window matches "${query}". Use list_windows.`;
    return `error: ${all.length} windows match "${query}": ${all.map((w) => `"${w.title}"`).join(", ")}. Use more title words.`;
  }

  private newWindow(opens: MockOpens, screen: number | undefined): MockWindow {
    const w: MockWindow = { ...structuredClone(opens), id: `new${this.nextId++}`, screen: screen ?? this.front()?.screen ?? 1, field: null };
    this.state.windows.unshift(w);
    this.state.front = w.id;
    return w;
  }

  private fileOpens(f: MockFile): MockOpens {
    const name = baseName(f.path);
    if (f.folder) return { app: "explorer", title: `${name} - File Explorer` };
    const e = ext(f.path);
    if (e === "doc" || e === "docx") return { app: "word", title: `${name} - Word`, editor: true };
    if (e === "txt" || e === "md") return { app: "notepad", title: `${name} - Notepad`, editor: true };
    if (e === "pdf") return { app: "edge", title: `${name} - Microsoft Edge` };
    return { app: "photos", title: `${name} - Photos` };
  }

  private event(kind: string, data: Record<string, string | number | boolean | null>): void {
    this.events.push({ kind, ...data });
  }
}
