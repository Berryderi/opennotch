// The executor: runs a step list one step at a time against the control helper, with the guardrails of the design
// ("Guardrails"): risky clicks wait for "confirm", every wait can be cancelled, a multi-step run stops when the mouse
// is moved, typing and keys go only to the window the command targeted, and every failure is a fixed code.
// Everything that touches time, the desktop or the launcher comes in through `ExecutorPorts`, so this file has no
// node, electron or DOM imports. Nothing read from the screen (names, titles) is ever logged or put in the pill.
import type { Rect } from "../screen/displays";
import { SCROLL_NOTCHES } from "../screen/commands";
import type { Point } from "../screen/point";
import type { Logger } from "../log";
import { readingMs } from "../agent/describe";
import { clickAsk, keyAsk } from "./askText";
import { fileLabel, fileQueryWords, holdsAll, nameHoldsAll, openablePath } from "./files";
import type { GroundResult } from "./ground";
import type { ControlHelperPort, FocusReply, HitReply, InputReply, UiElement, WindowInfo } from "./helper";
import { HIDDEN_CHARS, isRiskyName, refusalText, type RefusalCode } from "./safety";
import type { ScreenInfo } from "./screens";
import { describeStep, type KeyChord, type MouseButton, type ScrollAmount, type Step } from "./steps";
import { normalise } from "./text";
import { isBrowser } from "../agent/sends";
import { KIND_PREFIX } from "../fuzzy";
import { PAGE_PREFIX } from "../types";
import { CLEAR_KEY, escClearsLine, isTerminal, mayPaste, pasteAsk, RUN_KEY, runLineAsk, untypedLineAsk } from "./terminals";
import { runningWindow } from "./windowMatch";

export interface ControlUi {
  /** `whole`: a list to pick from, which the phone gets uncut however short the pill is. */
  say(text: string, tone: "info" | "doing" | "ok" | "warn", whole?: boolean): void;
  cue(rect: Rect, ms: number): void; // the "clicking…" ring
  hideCue(): void;
  badges(items: { n: number; rect: Rect }[] | null): void;
}
export type Outcome = { ok: true } | { ok: false; reason: string }; // reason: a fixed code, never screen text

/** `inBrowser`: everything launched was a website or page, so it may have opened as a new tab in a Chrome window. */
/** `choices`: when one name was said and the matcher is not sure, the catalog's best readings (labels, best first). */
export type OpenResult =
  | { status: "launched"; count: number; inBrowser: boolean }
  | { status: "unsure"; choices: string[] }
  | { status: "none" }
  | { status: "failed" };

/** At most this many choices are read out for an unsure "open". */
export const MAX_OPEN_CHOICES = 5;

export interface ExecutorPorts {
  helper: ControlHelperPort;
  screens(): ScreenInfo[];
  /** `pick`: launch that one of the choices an earlier "unsure" answer listed for the same words. */
  open(what: string, pick?: number): Promise<OpenResult>;
  /** Opens a file or folder a search found, with its default app; checks the type again before it does. */
  openFile(path: string, folder: boolean): Promise<OpenResult>;
  /** Name match, then the AI, composed by the controller. */
  ground(target: string, elements: UiElement[]): Promise<GroundResult>;
  ui: ControlUi;
  showHelp(): void;
  /** Calls `fn` once after `ms`, unless the returned function is called first. */
  after(ms: number, fn: () => void): () => void;
  now(): number;
  log: Logger;
}

export interface RunOptions {
  /** "agent": one step from the PC agent's tools (src/control/agentActTools.ts); like "grammar", no plan preview. */
  source: "grammar" | "ai" | "agent";
  /**
   * Asked right before text, a key or a named click is sent, with the window the executor is about to send it to (null: no window,
   * keys go to whatever has focus). False ends the run as "blocked" and nothing is sent. The helper then sends only
   * while that window is still in front ("changed" otherwise), so the window checked is the window that gets it.
   */
  inputGuard?: (win: WindowInfo | null, input: "type" | "click" | KeyChord) => boolean;
}
export type CancelReason = "voice" | "mouse" | "off";

/** Pause between steps, so the previous one has taken effect (a window opened, a page changed). */
export const STEP_SETTLE_MS = 400;
/** The AI's plan is shown this long before its first step, so the user can say "stop". */
export const PLAN_PREVIEW_MS = 1200;
/** The "clicking…" ring shows this long before a click. */
export const CUE_MS = 600;
/** How long a number choice or a "confirm" is waited for. */
export const ANSWER_WAIT_MS = 10_000;
/** A launched app's window is looked for this often, up to OPEN_WINDOW_WAIT_MS. */
export const OPEN_POLL_MS = 300;
export const OPEN_WINDOW_WAIT_MS = 8000;
/** After launching with nothing to follow, the run ends after this pause (the app is left to come up by itself). */
export const OPEN_SETTLE_MS = 600;
/** The pill when an "open" found the app already running (no screen text in it). */
const ALREADY_OPEN = "It was already open";
/**
 * A launch that only changed the front window's title (a new tab in the browser that was already in front) is
 * taken as that window only after this long, so a real new window has had its chance to appear first.
 */
export const OPEN_SAME_WINDOW_MS = 1500;
/** "show numbers" badges are removed after this long without a choice: what they point at will have moved on. */
export const NUMBERS_SHOWN_MS = 60_000;
/**
 * Steps that change which window is in front, where it is, or what is at a place in it (a scroll, or a key such as
 * Page Down), so number badges no longer point at the right thing.
 */
const BADGE_ENDING_OPS: ReadonlySet<Step["op"]> = new Set(["open", "focus", "focusScreen", "window", "scroll", "press"]);
/** Steps that need no window: after an `open`, the run does not wait for the app's window before one of these. */
const NO_WINDOW_OPS: ReadonlySet<Step["op"]> = new Set(["open", "focus", "focusScreen", "help", "hideNumbers"]);
/** The mouse counts as moved when it is farther than this from where the run left it (physical px). */
export const MOUSE_MOVED_PX = 12;
/** Side of the ring drawn around the pointer for "click here" in voice mode (physical px). */
export const HERE_BOX_PX = 56;
/** Most things numbered at once. */
export const MAX_NUMBERED = 99;
/** A list said to the phone names this many, each cut to this many characters. */
const MAX_SAID_ITEMS = 30;
const MAX_SAID_NAME = 30;
/** What "help" says. */
const HELP_TEXT = "Try: open Chrome, click Send, type hello, press enter, scroll down, close window, show numbers, or ask a question. Say stop to cancel.";

/** A name from the screen in a numbered list: one line, and nothing that reads as the next number or closes a quote. */
function saidName(name: string): string {
  const plain = name
    .replace(HIDDEN_CHARS, "")
    .replace(/[“”„‟«»"]/g, "'")
    .replace(/[,;\s]+/g, " ")
    .replace(/(\d)[.)]+/g, "$1")
    .trim();
  const chars = Array.from(plain);
  if (chars.length === 0) return "(no name)";
  return chars.length > MAX_SAID_NAME ? `${chars.slice(0, MAX_SAID_NAME - 1).join("").trimEnd()}…` : plain;
}

/** "1 Save, 2 Open. Say a number" */
function numberedList(names: string[]): string {
  const items = names.slice(0, MAX_SAID_ITEMS).map((name, i) => `${i + 1} ${saidName(name)}`);
  if (names.length > MAX_SAID_ITEMS) items.push(`and ${names.length - MAX_SAID_ITEMS} more`);
  return `${items.join(", ")}. Say a number`;
}
/** Wheel notches for each amount; "normal" is SCROLL_NOTCHES. */
export const SCROLL_LITTLE_NOTCHES = 3;
export const SCROLL_LOT_NOTCHES = 30;

const NOTCHES: Record<Exclude<ScrollAmount, "top" | "bottom">, number> = {
  little: SCROLL_LITTLE_NOTCHES,
  normal: SCROLL_NOTCHES,
  lot: SCROLL_LOT_NOTCHES,
};

/** Ends a run with a fixed code. Never carries screen text. */
class Stop extends Error {
  constructor(readonly code: RefusalCode) {
    super(code);
  }
}

const TIMEOUT = Symbol("timeout");
type Delivered = { n: number; button: MouseButton } | "confirm";

interface Waiting {
  deliver(value: Delivered): void;
  abort(): void;
  kind: "sleep" | "number" | "confirm";
}

interface Session {
  cancelled: RefusalCode | null;
  waiting: Waiting | null;
  /**
   * The window the run acts on, once a step has used or chosen one (null: the foreground window). Kept with its
   * process, so the run follows the same app's own dialog or new window but never another app's.
   */
  target: { hwnd: number; pid: number } | null;
  /** Where the run last put the pointer; moving it away ends a multi-step run. */
  lastPointer: Point | null;
  /** Badges shown only to pick one of several matches; removed when the run ends. */
  choiceBadges: boolean;
  note: string | null;
  /** A terminal's command line as this run made it (emptied, then typed); text null: not known (null line: not touched). */
  line: { hwnd: number; text: string | null } | null;
  /** The run has said its own answer (a list, help): no "Done" after it. */
  quiet: boolean;
}

/** Something chosen to be clicked: where it is, the window it was read from, and whether it needs "confirm". */
interface ClickTarget {
  rect: Rect;
  /** Kept in memory to check the thing is still there at click time; never logged or shown. */
  name: string;
  hwnd: number;
  /** The window it was read from, for the app's name in the question. */
  win: WindowInfo;
  risky: boolean;
  cut: boolean;
}

interface Numbered extends ClickTarget {
  n: number;
}

/**
 * Guardrail 6 on what the helper read: a risky word in the name, or a name the helper had to cut (the risky word
 * may be past the cut, so the name proves nothing).
 */
function needsConfirm(element: Pick<UiElement, "name" | "cut">): boolean {
  return element.cut === true || isRiskyName(element.name);
}

/** A spoken or planned Delete, in fixed words (follow-up 5.1; security row 7). */
const PLAN_DELETE_ASK = "Press Delete in File Explorer: this deletes what is selected. Say confirm, or stop";
const PLAN_DELETE_NO_WINDOW_ASK = "Press Delete with no window in front: it may delete what is selected. Say confirm, or stop";

/** File Explorer's windows, and the desktop's (explorer owns both). */
function isExplorer(win: WindowInfo): boolean {
  return win.process.toLowerCase().replace(/\.exe$/, "") === "explorer";
}

/** Chrome's windows (the helper sends the process name without ".exe"; either form is accepted). */
function isChrome(win: WindowInfo): boolean {
  return win.process.toLowerCase().replace(/\.exe$/, "") === "chrome";
}

function sameFocus(a: FocusReply, b: FocusReply): boolean {
  if (!a.ok || !b.ok) return a.ok === b.ok;
  return a.name === b.name && a.cut === b.cut && a.editable === b.editable && a.page === b.page;
}

function centre(rect: Rect): Point {
  return { x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y + rect.h / 2) };
}

function inside(rect: Rect, p: Point): boolean {
  return p.x >= rect.x && p.x < rect.x + rect.w && p.y >= rect.y && p.y < rect.y + rect.h;
}

function farther(a: Point, b: Point, px: number): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) > px;
}

export class Executor {
  private session: Session | null = null;
  private numbered: Numbered[] = [];
  private stopNumbersTimer: (() => void) | null = null;
  private confirming = false;
  private asked = 0;

  constructor(private readonly ports: ExecutorPorts) {}

  get busy(): boolean {
    return this.session !== null;
  }
  get awaitingConfirm(): boolean {
    return this.confirming;
  }
  /** A run waits for a number: a badge, or one of the choices for an unsure "open". */
  get awaitingNumber(): boolean {
    return this.session?.waiting?.kind === "number";
  }
  get numbersShown(): boolean {
    return this.numbered.length > 0;
  }

  /** Stops the run, hides the ring and the number badges. Safe with nothing running. */
  cancel(reason: CancelReason): void {
    this.abort(reason === "mouse" ? "mouse" : "cancelled");
    this.clearNumbers();
    this.ports.ui.hideCue();
  }

  /** All the time runs have spent waiting for an answer: the agent does not count it as its own. */
  get askedMs(): number {
    return this.asked;
  }

  /** "confirm": goes ahead with the risky click that is waiting. False when nothing was waiting. */
  confirm(): boolean {
    const w = this.session?.waiting;
    if (!w || w.kind !== "confirm") return false;
    w.deliver("confirm");
    return true;
  }

  async run(steps: Step[], opts: RunOptions): Promise<Outcome> {
    const only = steps.length === 1 ? steps[0] : undefined;
    // While a run waits for a badge number, "twelve" arrives as a one-step run: it answers the wait.
    if (only?.op === "clickNumber" && this.session?.waiting?.kind === "number") {
      this.session.waiting.deliver({ n: only.n, button: only.button });
      return { ok: true };
    }
    this.abort("cancelled");
    const s: Session = { cancelled: null, waiting: null, target: null, lastPointer: null, choiceBadges: false, note: null, line: null, quiet: false };
    this.session = s;
    const started = this.ports.now();
    let outcome: Outcome;
    try {
      outcome = await this.runSteps(s, steps, opts);
    } catch (err) {
      const code: RefusalCode = err instanceof Stop ? err.code : "helper";
      outcome = { ok: false, reason: code };
    } finally {
      this.finish(s);
    }
    this.report(s, outcome);
    this.ports.log.info("control.run", {
      source: opts.source,
      steps: steps.length,
      ok: outcome.ok,
      reason: outcome.ok ? undefined : outcome.reason,
      ms: this.ports.now() - started,
    });
    return outcome;
  }

  // ---------- run plumbing ----------

  private abort(code: RefusalCode): void {
    const s = this.session;
    if (!s || s.cancelled) return;
    s.cancelled = code;
    s.waiting?.abort();
  }

  private finish(s: Session): void {
    if (s.choiceBadges) this.clearNumbers();
    if (this.session === s) {
      this.session = null;
      this.confirming = false;
      this.ports.ui.hideCue();
    }
  }

  private report(s: Session, outcome: Outcome): void {
    if (this.session !== null) return; // a newer run owns the pill now
    if (outcome.ok) {
      // A list just said is the answer: a "Done" over it would take its card away.
      if (!s.quiet || s.note) this.ports.ui.say(s.note ?? "Done", "ok");
    } else {
      this.ports.ui.say(refusalText(outcome.reason), outcome.reason === "cancelled" ? "info" : "warn");
    }
  }

  private alive(s: Session): void {
    if (s.cancelled) throw new Stop(s.cancelled);
  }

  /** Waits `ms`, or for a delivered answer; throws if the run is cancelled meanwhile. */
  private async wait(s: Session, ms: number, kind: Waiting["kind"]): Promise<Delivered | typeof TIMEOUT> {
    this.alive(s);
    const from = this.ports.now();
    const result = await new Promise<Delivered | typeof TIMEOUT | "aborted">((resolve) => {
      const stopTimer = this.ports.after(ms, () => finish(TIMEOUT));
      const finish = (value: Delivered | typeof TIMEOUT | "aborted"): void => {
        stopTimer();
        if (s.waiting === waiting) s.waiting = null;
        resolve(value);
      };
      const waiting: Waiting = { kind, deliver: (v) => finish(v), abort: () => finish("aborted") };
      s.waiting = waiting;
    });
    if (kind !== "sleep") this.asked += this.ports.now() - from;
    this.alive(s);
    return result === "aborted" ? TIMEOUT : result;
  }

  private async sleep(s: Session, ms: number): Promise<void> {
    await this.wait(s, ms, "sleep");
  }

  /** A helper call: a rejection is "helper"; the run is checked again after the await. */
  private async call<T>(s: Session, fn: () => Promise<T>): Promise<T> {
    this.alive(s);
    let value: T;
    try {
      value = await fn();
    } catch {
      this.alive(s);
      throw new Stop("helper");
    }
    this.alive(s);
    return value;
  }

  private async input(s: Session, fn: () => Promise<InputReply>): Promise<void> {
    const reply = await this.call(s, fn);
    if (!reply.ok) throw new Stop(reply.reason);
  }

  private clearNumbers(): void {
    this.stopNumbersTimer?.();
    this.stopNumbersTimer = null;
    if (this.numbered.length === 0) return;
    this.numbered = [];
    this.ports.ui.badges(null);
  }

  private setNumbers(targets: ClickTarget[]): void {
    this.stopNumbersTimer?.();
    this.stopNumbersTimer = null;
    this.numbered = targets.map((t, i) => ({ ...t, n: i + 1 }));
    this.ports.ui.badges(this.numbered.map(({ n, rect }) => ({ n, rect })));
  }

  private target(win: WindowInfo, element: UiElement): ClickTarget {
    return { rect: element.rect, name: element.name, hwnd: win.hwnd, win, risky: needsConfirm(element), cut: element.cut === true };
  }

  // ---------- the steps ----------

  private async runSteps(s: Session, steps: Step[], opts: RunOptions): Promise<Outcome> {
    if (opts.source === "ai" && steps.length > 0) {
      this.ports.ui.say(steps.map(describeStep).join(", "), "info");
      await this.sleep(s, PLAN_PREVIEW_MS);
    }
    const multi = steps.length > 1;
    if (multi) s.lastPointer = await this.call(s, () => this.ports.helper.pointer());
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i]!;
      if (i > 0) {
        await this.sleep(s, STEP_SETTLE_MS);
        if (multi) await this.checkMouse(s);
      }
      if (multi) this.ports.ui.say(describeStep(step), "doing");
      const began = this.ports.now();
      await this.step(s, step, opts, steps[i + 1]);
      this.ports.log.info("control.step", { op: step.op, ms: this.ports.now() - began });
    }
    return { ok: true };
  }

  private async checkMouse(s: Session): Promise<void> {
    if (!s.lastPointer) return;
    const now = await this.call(s, () => this.ports.helper.pointer());
    if (farther(now, s.lastPointer, MOUSE_MOVED_PX)) throw new Stop("mouse");
  }

  private async step(s: Session, step: Step, opts: RunOptions, next: Step | undefined): Promise<void> {
    // Number badges point at places in one window as it was: a step that changes windows makes them wrong.
    if (BADGE_ENDING_OPS.has(step.op)) this.clearNumbers();
    // Only the run's own typing, Esc and Enter (terminalKey) keep a terminal's line known. Any other step may change
    // it unseen (a scroll's ctrl+home deletes input in PowerShell, a click moves the cursor, a new window takes keys).
    if (s.line !== null && step.op !== "type" && step.op !== "press") s.line = { hwnd: s.line.hwnd, text: null };
    switch (step.op) {
      case "open":
        return this.open(s, step.what, step.screen, next !== undefined && !NO_WINDOW_OPS.has(next.op), next === undefined, step.file);
      case "focus":
        return this.focus(s, step.what);
      case "focusScreen":
        return this.focusScreen(s, step.screen);
      case "click":
        return this.clickNamed(s, step.what, step.button, opts);
      case "clickHere":
        return this.clickHere(s, step.button, opts);
      case "clickNumber":
        return this.clickNumber(s, step.n, step.button, opts.source);
      case "showNumbers":
        return this.showNumbers(s, step.screen);
      case "hideNumbers":
        this.clearNumbers();
        return;
      case "type": {
        const win = await this.targetWindow(s);
        if (opts.inputGuard && !opts.inputGuard(win, "type")) throw new Stop("blocked");
        let known: string | null = null;
        if (isTerminal(win) && opts.source !== "agent") {
          // The line Enter would run, as far as this run knows it. Unknown at the start of every run (the owner or an
          // earlier run may have left text there), until the run empties it itself: Esc before its first typing into
          // this window, in shells where Esc does that. Never after (it would wipe what Tab completed).
          if (s.line?.hwnd === win.hwnd) known = s.line.text;
          else if (escClearsLine(win)) {
            await this.input(s, () => this.ports.helper.keys(CLEAR_KEY, win.hwnd));
            known = "";
          }
        }
        await this.input(s, () => this.ports.helper.type(step.text, win.hwnd));
        if (isTerminal(win)) s.line = { hwnd: win.hwnd, text: known === null ? null : known + step.text };
        return;
      }
      case "press": {
        const win = await this.optionalTarget(s);
        if (opts.inputGuard && !opts.inputGuard(win, step.keys)) throw new Stop("blocked");
        if (win && isTerminal(win) && opts.source !== "agent") {
          // Enter runs the line and a paste can carry a line break: both wait for "confirm" (follow-up 2, item 4).
          // The agent's own keys are confirmed by its driver instead, so they are not asked twice.
          await this.terminalKey(s, win, step.keys, opts.source);
          return this.input(s, () => this.ports.helper.keys(step.keys, win.hwnd));
        }
        if (opts.source !== "agent" && step.keys === "delete" && (win === null || isExplorer(win))) {
          // Delete in File Explorer deletes the selected files, from an AI plan (the planner built "open File Explorer,
          // click the file, press delete" for "delete the file called ...") or from the owner's own spoken "press
          // delete" (security row 7: a mishearing or a selection they forgot). Like a risky click, it waits for the
          // owner's "confirm". The agent's own keys are confirmed by its driver. The key still goes only to `win`
          // (the helper refuses it once another window is in front).
          await this.askConfirm(s, win ? win.rect : null, win ? PLAN_DELETE_ASK : PLAN_DELETE_NO_WINDOW_ASK);
        } else if (!(win && isTerminal(win))) {
          await this.askAboutKey(s, win, step.keys, opts.source);
        }
        return this.input(s, () => this.ports.helper.keys(step.keys, win ? win.hwnd : null));
      }
      case "scroll":
        return this.scroll(s, step.direction, step.amount);
      case "window":
        return this.windowStep(s, step.action, step.screen);
      case "help":
        this.ports.showHelp();
        this.ports.ui.say(HELP_TEXT, "info");
        s.quiet = true;
        return;
    }
  }

  /**
   * A key for a terminal from the grammar or a plan. Enter: on a line this run emptied, typed and can show whole, ask
   * with that line; on any other line, a plan's Enter is refused and the owner's own spoken one asks, saying so; once
   * sent, the line is empty. A key that may paste asks. Esc empties the line in ESC_CLEARS shells; any other key (Tab
   * completes, Up recalls) changes the line in ways the run can't see: it is no longer known.
   */
  private async terminalKey(s: Session, win: WindowInfo, keys: KeyChord, source: "grammar" | "ai"): Promise<void> {
    if (keys === RUN_KEY) {
      const line = s.line?.hwnd === win.hwnd ? s.line.text : null;
      if (line !== null && line.trim() !== "") {
        const ask = runLineAsk(win, line);
        if (ask === null) throw new Stop("terminal_line");
        await this.askConfirm(s, win.rect, ask);
      } else if (source === "grammar") {
        await this.askConfirm(s, win.rect, untypedLineAsk(win));
      } else {
        throw new Stop("terminal_line");
      }
      s.line = { hwnd: win.hwnd, text: "" };
      return;
    }
    s.line = { hwnd: win.hwnd, text: keys === CLEAR_KEY && escClearsLine(win) ? "" : null };
    if (mayPaste(keys)) await this.askConfirm(s, win.rect, pasteAsk(win, keys));
  }

  private screenNumbered(n: number): ScreenInfo {
    const screen = this.ports.screens().find((sc) => sc.number === n);
    if (!screen) throw new Stop("not_found");
    return screen;
  }

  private screenOf(win: WindowInfo): ScreenInfo | undefined {
    const c = centre(win.rect);
    return this.ports.screens().find((sc) => inside(sc.bounds, c));
  }

  /** Front-most non-minimised window whose centre is on the screen. */
  private async windowOnScreen(s: Session, n: number): Promise<WindowInfo> {
    const screen = this.screenNumbered(n);
    const wins = await this.call(s, () => this.ports.helper.windows());
    const win = wins.find((w) => !w.minimized && inside(screen.bounds, centre(w.rect)));
    if (!win) throw new Stop("no_window");
    return win;
  }

  /** The window the step acts on: the one an earlier step chose, else the foreground window. */
  private async targetWindow(s: Session): Promise<WindowInfo> {
    const win = await this.optionalTarget(s);
    if (!win) throw new Stop("no_window");
    return win;
  }

  /**
   * Same, but no window at all is fine (a key press can go to whatever has focus). The first window a run uses
   * becomes its target (guardrail 7): a later step is sent for that window, so the helper refuses it with "changed"
   * if another app has taken the front meanwhile.
   */
  private async optionalTarget(s: Session): Promise<WindowInfo | null> {
    const wins = await this.call(s, () => this.ports.helper.windows());
    const front = wins.find((w) => w.foreground);
    let win = front;
    if (s.target !== null) {
      const pinned = s.target;
      win = wins.find((w) => w.hwnd === pinned.hwnd);
      // The same app's own dialog or new window took the front (or its first window closed): the run follows it.
      if (front && front.hwnd !== pinned.hwnd && front.pid === pinned.pid) win = front;
      if (!win) throw new Stop("gone");
    }
    if (!win) return null;
    if (win.elevated) throw new Stop("elevated");
    s.target = { hwnd: win.hwnd, pid: win.pid };
    return win;
  }

  /**
   * `follow`: the next step acts on a window, so it must be the launched app's and not whatever was in front before.
   */
  /**
   * `follow`: the next step needs the opened app's window. `last`: nothing comes after it in this run. A last open
   * also waits for its window and brings it to the front: with no recent keyboard or mouse input (voice only),
   * Windows keeps a newly launched app behind the window in front, and the next "close window" would close that one.
   */
  private async open(s: Session, what: string, screenNumber: number | undefined, follow: boolean, last: boolean, file?: { folder: boolean }): Promise<void> {
    const screen = screenNumber === undefined ? null : this.screenNumbered(screenNumber);
    const watch = screen !== null || follow || last;
    const before = await this.windowsBeforeOpen(s, watch);
    const running = file ? null : runningWindow(before, what);
    if (running) {
      // Already open (behind other windows, or minimized): that window comes forward instead of a launch that would
      // reuse it and leave it behind. Matched by whole words of its app name or title (windowMatch.ts).
      s.note = ALREADY_OPEN;
      await this.bringForward(s, running, screen, follow);
      if (s.note === ALREADY_OPEN) s.note = running.foreground ? `${ALREADY_OPEN} and in front` : `${ALREADY_OPEN}: brought it to the front`;
      return;
    }
    let result = file ? await this.openPath(s, what, file.folder) : await this.call(s, () => this.ports.open(what));
    if (!file && (result.status === "unsure" || result.status === "none")) {
      // Not a sure app. A file or folder whose name holds every spoken word beats the launcher's unsure guesses: one is
      // opened, several are the card. A guess that is itself named so (a website with no default profile is "unsure"
      // though its name is exact) stays in front of them; a browser page does not. With no such file, other found files
      // join the guesses (apps first).
      const apps = result.status === "unsure" ? result.choices.slice(0, MAX_OPEN_CHOICES) : [];
      const files = await this.findFiles(s, what);
      const asFile = (f: { path: string; folder: boolean }) => ({ label: fileLabel(f.path), app: -1, file: f });
      const named = files.filter((f) => nameHoldsAll(f.path, what));
      const guesses = apps.map((label, i) => ({ label, app: i, file: null }));
      const words = fileQueryWords(what) ?? [];
      const exact = guesses.filter((g) => !g.label.startsWith(PAGE_PREFIX) && holdsAll(g.label.replace(KIND_PREFIX, ""), words));
      const options = (named.length > 0 ? [...exact, ...named.map(asFile)] : [...guesses, ...files.map(asFile)]).slice(0, MAX_OPEN_CHOICES);
      if (options.length > 0) {
        // One file and nothing else: it is opened, and the pill says which.
        const chosen = options.length === 1 && options[0]!.file ? options[0]! : options[await this.chooseOpen(s, options.map((o) => o.label))]!;
        const file = chosen.file;
        result = file ? await this.call(s, () => this.ports.openFile(file.path, file.folder)) : await this.call(s, () => this.ports.open(what, chosen.app));
        if (file && result.status === "launched") s.note = `Opened ${chosen.label}`;
      }
    }
    if (result.status === "unsure") throw new Stop("unsure_open");
    if (result.status === "none") throw new Stop("none_open");
    if (result.status === "failed") throw new Stop("launch_failed");
    s.target = null;
    if (!watch) {
      await this.sleep(s, OPEN_SETTLE_MS);
      return;
    }
    const win = await this.openedWindow(s, before, result.inBrowser);
    if (!win) {
      // Never carry on against the window that was in front before the launch.
      if (follow) throw new Stop("no_window");
      s.note = screen ? "Opened, but couldn't find its window to move" : `${s.note ?? "Opened"}, but its window didn't come to the front`;
      return;
    }
    await this.bringForward(s, win, screen, follow);
  }

  /**
   * The window an open launched or found running: moved to the named screen, made the run's target, and brought to
   * the front. With a following step a refused focus ends the run; otherwise the pill says it is behind.
   */
  private async bringForward(s: Session, win: WindowInfo, screen: ScreenInfo | null, follow: boolean): Promise<void> {
    if (win.elevated) {
      // An administrator window can't be moved or focused from here; one that just opened by itself is left as it is.
      if (screen || follow) throw new Stop("elevated");
      return;
    }
    if (screen) await this.input(s, () => this.ports.helper.moveWindow(win.hwnd, screen.work));
    s.target = { hwnd: win.hwnd, pid: win.pid };
    if (win.foreground) return;
    if (follow) {
      await this.input(s, () => this.ports.helper.focus(win.hwnd));
      return;
    }
    const focused = await this.call(s, () => this.ports.helper.focus(win.hwnd));
    if (!focused.ok) s.note = `${s.note ?? "Opened"}, but it is behind another window`;
  }

  /**
   * The windows before an open, to find one already running and, when the run watches the launch, to tell a new
   * window from the old ones. A lone open in a list ("open spotify and discord") did not read them before: there a
   * failed read is no windows, and the app is launched as before.
   */
  private async windowsBeforeOpen(s: Session, watch: boolean): Promise<WindowInfo[]> {
    try {
      return await this.call(s, () => this.ports.helper.windows());
    } catch (err) {
      if (!watch && err instanceof Stop && err.code === "helper") return [];
      throw err;
    }
  }

  /** A path the agent's file search returned, already checked: the port checks it again. Never a name search or a card. */
  private async openPath(s: Session, path: string, folder: boolean): Promise<OpenResult> {
    const result = await this.call(s, () => this.ports.openFile(path, folder));
    if (result.status === "launched") s.note = `Opened ${fileLabel(path)}`;
    return result;
  }

  /** Openable files and folders named like `what` (none when the search is off or refuses; never a program). */
  private async findFiles(s: Session, what: string): Promise<{ path: string; folder: boolean }[]> {
    const words = fileQueryWords(what);
    if (!words) return [];
    let found;
    try {
      found = await this.call(s, () => this.ports.helper.find(words));
    } catch (err) {
      // A search that fails is no files: the launcher's own answer still stands. Stop and cancel still end the run.
      if (err instanceof Stop && err.code === "helper") return [];
      throw err;
    }
    if (!found.ok) return [];
    const seen = new Set<string>();
    return found.items.filter((f) => openablePath(f.path, f.folder) && !seen.has(f.path.toLowerCase()) && seen.add(f.path.toLowerCase()));
  }

  /** Reads out the choices for an unsure "open" and waits for a number; returns the chosen index. */
  private async chooseOpen(s: Session, choices: string[]): Promise<number> {
    const list = choices.slice(0, MAX_OPEN_CHOICES);
    if (list.length === 0) throw new Stop("unsure_open");
    // Catalog labels (the launcher's own list), never screen text.
    const ask = `Which one? ${list.map((label, i) => `${i + 1} ${label}`).join(", ")}. Say a number`;
    this.ports.ui.say(ask, "info", true);
    const answer = await this.wait(s, ANSWER_WAIT_MS + readingMs(ask), "number");
    if (answer === TIMEOUT) throw new Stop("timeout");
    if (answer === "confirm" || answer.n < 1 || answer.n > list.length) throw new Stop("unsure_open");
    return answer.n - 1;
  }

  /**
   * The window a launch produced, looked for every OPEN_POLL_MS up to OPEN_WINDOW_WAIT_MS: a window that was not
   * there before; else another window that has come to the front and stayed there (an app that reused its window);
   * else, after OPEN_SAME_WINDOW_MS, the same front window with a new title (a new tab). Null when nothing changed.
   * The new-title rule holds only for a page launch into a Chrome window: chat apps, players and terminals rename
   * themselves on their own, and text meant for the launched app must never go to one of them.
   */
  private async openedWindow(s: Session, before: WindowInfo[], inBrowser: boolean): Promise<WindowInfo | null> {
    const known = new Set(before.map((w) => w.hwnd));
    const frontBefore = before.find((w) => w.foreground);
    let lastFront: number | null = null;
    for (let waited = 0; waited <= OPEN_WINDOW_WAIT_MS; waited += OPEN_POLL_MS) {
      const wins = await this.call(s, () => this.ports.helper.windows());
      const fresh = wins.find((w) => !known.has(w.hwnd) && !w.minimized);
      if (fresh) return fresh;
      const front = wins.find((w) => w.foreground);
      if (front && front.hwnd !== frontBefore?.hwnd) {
        if (lastFront === front.hwnd) return front;
        lastFront = front.hwnd;
      } else {
        lastFront = null;
        if (inBrowser && front && isChrome(front) && front.title !== frontBefore?.title && waited >= OPEN_SAME_WINDOW_MS) return front;
      }
      await this.sleep(s, OPEN_POLL_MS);
    }
    return null;
  }

  private async moveTo(s: Session, win: WindowInfo, screen: ScreenInfo): Promise<void> {
    if (win.elevated) throw new Stop("elevated");
    await this.input(s, () => this.ports.helper.moveWindow(win.hwnd, screen.work));
    s.target = { hwnd: win.hwnd, pid: win.pid };
  }

  private async focus(s: Session, what: string): Promise<void> {
    const words = normalise(what).split(" ").filter((w) => w !== "");
    const wins = await this.call(s, () => this.ports.helper.windows());
    // The window an "open" of the same name would bring forward (whole words, never a tab title) comes first, so
    // "type hello in notepad" types into the window the controller found; then any window holding the words.
    const win =
      runningWindow(wins, what) ??
      wins.find((w) => {
        // A browser is found by its own name, never by a tab title: any page sets its title (follow-up 2, item 3).
        const hay = normalise(isBrowser(w) ? w.process : `${w.process} ${w.title}`);
        return words.length > 0 && words.every((word) => hay.includes(word));
      });
    if (!win) throw new Stop("not_found");
    if (win.elevated) throw new Stop("elevated");
    await this.input(s, () => this.ports.helper.focus(win.hwnd));
    s.target = { hwnd: win.hwnd, pid: win.pid };
  }

  private async focusScreen(s: Session, n: number): Promise<void> {
    const win = await this.windowOnScreen(s, n);
    if (win.elevated) throw new Stop("elevated");
    await this.input(s, () => this.ports.helper.focus(win.hwnd));
    s.target = { hwnd: win.hwnd, pid: win.pid };
  }

  // ---------- clicking ----------

  private async scanTarget(s: Session, screen?: number): Promise<{ hwnd: number; elements: UiElement[]; win: WindowInfo }> {
    const win = screen === undefined ? await this.targetWindow(s) : await this.windowOnScreen(s, screen);
    if (win.elevated) throw new Stop("elevated");
    const reply = await this.call(s, () => this.ports.helper.scan(win.hwnd));
    return { hwnd: win.hwnd, elements: reply.elements, win };
  }

  private async clickNamed(s: Session, what: string, button: MouseButton, opts: RunOptions): Promise<void> {
    const { elements, win } = await this.scanTarget(s);
    // The click is sent only to this window (the hit test before it refuses any other), so this is the one checked.
    if (opts.inputGuard && !opts.inputGuard(win, "click")) throw new Stop("blocked");
    await this.terminalClick(s, win, win.rect, button, opts.source);
    let found: GroundResult;
    try {
      found = await this.call(s, () => this.ports.ground(what, elements));
    } catch (err) {
      if (err instanceof Stop && err.code === "cancelled") throw err;
      found = { kind: "none" };
    }
    let index: number;
    if (found.kind === "one") {
      index = found.index;
    } else if (found.kind === "many" && found.indexes.length > 0) {
      index = await this.chooseAmong(s, win, elements, found.indexes);
    } else {
      throw new Stop("not_found");
    }
    const el = elements[index];
    if (!el) throw new Stop("not_found");
    await this.clickElement(s, this.target(win, el), button);
  }

  /** Numbers the candidates, waits for the user to say one, and returns the chosen element's index. */
  private async chooseAmong(s: Session, win: WindowInfo, elements: UiElement[], indexes: number[]): Promise<number> {
    const picks = indexes.filter((i) => elements[i] !== undefined).slice(0, MAX_NUMBERED);
    this.setNumbers(picks.map((i) => this.target(win, elements[i]!)));
    s.choiceBadges = true;
    const ask = `Which one? ${numberedList(picks.map((i) => elements[i]!.name))}`;
    this.ports.ui.say(ask, "info", true);
    const answer = await this.wait(s, ANSWER_WAIT_MS + readingMs(ask), "number");
    if (answer === TIMEOUT) throw new Stop("timeout");
    if (answer === "confirm") throw new Stop("not_found");
    const chosen = picks[answer.n - 1];
    if (chosen === undefined) throw new Stop("not_found");
    this.clearNumbers();
    s.choiceBadges = false;
    return chosen;
  }

  private async clickNumber(s: Session, n: number, button: MouseButton, source: RunOptions["source"]): Promise<void> {
    const item = this.numbered.find((b) => b.n === n);
    if (!item) throw new Stop("not_found");
    this.clearNumbers();
    if (item.win) await this.terminalClick(s, item.win, item.rect, button, source);
    await this.clickElement(s, item, button);
  }

  /**
   * Risky-name confirm, the ring, the mouse check, then the click. The confirm and the ring take time, and the
   * target was read before them, so right before the click the helper is asked what is at the point now: another
   * window there ends the run ("changed"), and something risky there that was not confirmed is asked about first.
   * A "confirm" counts only for what it was asked about: if that is no longer what is at the point, the run ends
   * ("moved": same window, different thing, so the pill does not blame another window).
   * The click itself is sent for the window the target was read from, and the helper refuses it for any other.
   */
  private async clickElement(s: Session, target: ClickTarget, button: MouseButton): Promise<void> {
    const at = centre(target.rect);
    let confirmed = false;
    if (target.risky) {
      await this.askConfirm(s, target.rect, clickAsk(target.name, target.win, { nameCut: target.cut }));
      confirmed = true;
    }
    await this.ring(s, target.rect);
    const there = await this.hitAt(s, at, target.hwnd);
    if (confirmed) {
      // The user said yes to this thing by its name: it must still be what the click would reach.
      if (!there.names.includes(target.name)) throw new Stop("moved");
    } else {
      await this.askIfRisky(s, at, target.rect, target.win, there);
    }
    await this.input(s, () => this.ports.helper.click(at, button, target.hwnd));
    this.clearNumbers();
    s.lastPointer = at;
  }

  /** Asks about something risky or unread found at the point right before a click, naming what is really there. */
  private async askIfRisky(s: Session, at: Point, rect: Rect, win: WindowInfo | null, there: Extract<HitReply, { ok: true }>): Promise<void> {
    const risky = there.names.find(isRiskyName);
    if (!there.cut && risky === undefined) return;
    await this.askConfirm(s, rect, clickAsk(risky ?? there.names[0] ?? "", win, { unread: there.cut }));
    // As on the early path: the ring shows again after the yes, and moving the mouse during it stops the click.
    await this.ring(s, rect);
    // The yes was for what was there when it was asked; anything different by now is not what was confirmed.
    const now = await this.hitAt(s, at, there.hwnd);
    if (now.cut !== there.cut || now.names.length !== there.names.length || now.names.some((n, i) => n !== there.names[i])) throw new Stop("moved");
  }

  /** Enter, Space and Delete can press or remove what has the keyboard: asked about by name (askText.ts). */
  private async askAboutKey(s: Session, win: WindowInfo | null, keys: KeyChord, source: RunOptions["source"]): Promise<void> {
    if (keys !== "enter" && keys !== "space" && keys !== "delete") return;
    const focus = await this.call(s, () => this.ports.helper.focused());
    const ask = keyAsk(keys, focus, win, source === "grammar");
    if (ask === null) return;
    await this.askConfirm(s, win ? win.rect : null, ask);
    // The yes was for that thing: the key goes only if it still has the keyboard.
    if (!sameFocus(focus, await this.call(s, () => this.ports.helper.focused()))) throw new Stop("focus_moved");
  }

  /** Shows the ring and waits for "confirm": time to read the question, then to answer. No answer ends the run. */
  private async askConfirm(s: Session, rect: Rect | null, ask: string): Promise<void> {
    const ms = ANSWER_WAIT_MS + readingMs(ask);
    this.confirming = true;
    if (rect) this.ports.ui.cue(rect, ms);
    this.ports.ui.say(ask, "warn");
    try {
      const answer = await this.wait(s, ms, "confirm");
      if (answer === TIMEOUT) throw new Stop("timeout");
    } finally {
      this.confirming = false;
      this.ports.ui.hideCue();
    }
  }

  /** What a click at `at` would reach now; the run ends unless it is still inside window `hwnd`. */
  private async hitAt(s: Session, at: Point, hwnd: number): Promise<Extract<HitReply, { ok: true }>> {
    const there = await this.call(s, () => this.ports.helper.hit(at));
    // A hit test Windows refused means nothing could be read there: say that, not the generic "wouldn't let me".
    if (!there.ok) throw new Stop(there.reason === "blocked" ? "unreadable" : there.reason);
    if (there.hwnd !== hwnd) throw new Stop("changed");
    return there;
  }

  /** Shows the ring on `rect` for CUE_MS, and ends the run if the mouse moved while it showed. */
  private async ring(s: Session, rect: Rect): Promise<void> {
    const before = await this.call(s, () => this.ports.helper.pointer());
    this.ports.ui.cue(rect, CUE_MS);
    try {
      await this.sleep(s, CUE_MS);
    } finally {
      this.ports.ui.hideCue();
    }
    const after = await this.call(s, () => this.ports.helper.pointer());
    if (farther(after, before, MOUSE_MOVED_PX)) throw new Stop("mouse");
  }

  /** A click in a terminal may move the cursor in the line, and a right-click pastes in a classic console. True: asked. */
  private async terminalClick(s: Session, win: WindowInfo, rect: Rect, button: MouseButton, source: RunOptions["source"]): Promise<boolean> {
    if (!isTerminal(win)) return false;
    s.line = { hwnd: win.hwnd, text: null };
    if (button !== "right" || source === "agent") return false;
    await this.askConfirm(s, rect, pasteAsk(win, "right-click"));
    return true;
  }

  private async clickHere(s: Session, button: MouseButton, { source }: RunOptions): Promise<void> {
    const at = await this.call(s, () => this.ports.helper.pointer());
    const half = HERE_BOX_PX / 2;
    const box: Rect = { x: at.x - half, y: at.y - half, w: HERE_BOX_PX, h: HERE_BOX_PX };
    await this.ring(s, box);
    // The same rule as a click by name: what is under the pointer is read, and a risky thing is asked about.
    let there = await this.call(s, () => this.ports.helper.hit(at));
    if (!there.ok) throw new Stop(there.reason === "blocked" ? "unreadable" : there.reason);
    const { hwnd } = there;
    const win = (await this.call(s, () => this.ports.helper.windows())).find((w) => w.hwnd === hwnd) ?? null;
    if (win && (await this.terminalClick(s, win, box, button, source))) {
      await this.ring(s, box);
      there = await this.hitAt(s, at, hwnd);
    }
    await this.askIfRisky(s, at, box, win, there);
    // The click goes to the point and window that were read, wherever the pointer is by now.
    await this.input(s, () => this.ports.helper.click(at, button, hwnd));
    s.lastPointer = at;
  }

  private async showNumbers(s: Session, screen: number | undefined): Promise<void> {
    const { elements, win } = await this.scanTarget(s, screen);
    this.setNumbers(elements.slice(0, MAX_NUMBERED).map((e) => this.target(win, e)));
    if (this.numbered.length > 0) this.stopNumbersTimer = this.ports.after(NUMBERS_SHOWN_MS, () => this.clearNumbers());
    const names = elements.slice(0, MAX_NUMBERED).map((e) => e.name);
    this.ports.ui.say(names.length > 0 ? `Numbers: ${numberedList(names)}` : "Nothing to click here", "info", true);
    s.quiet = true;
  }

  // ---------- scrolling and windows ----------

  private async scroll(s: Session, direction: "up" | "down", amount: ScrollAmount): Promise<void> {
    if (amount === "top" || amount === "bottom") {
      const win = await this.optionalTarget(s);
      const chord = amount === "top" ? "ctrl+home" : "ctrl+end";
      return this.input(s, () => this.ports.helper.keys(chord, win ? win.hwnd : null));
    }
    const notches = NOTCHES[amount] * (direction === "up" ? 1 : -1);
    const win = await this.targetWindow(s);
    const at = centre(win.rect);
    await this.input(s, () => this.ports.helper.scroll(at, notches));
    s.lastPointer = at;
  }

  private async windowStep(s: Session, action: string, screenNumber: number | undefined): Promise<void> {
    const win = await this.targetWindow(s);
    switch (action) {
      case "close":
      case "minimize":
      case "maximize":
      case "restore":
        return this.input(s, () => this.ports.helper.windowOp(win.hwnd, action));
      case "snapLeft":
        return this.input(s, () => this.ports.helper.keys("win+left", win.hwnd));
      case "snapRight":
        return this.input(s, () => this.ports.helper.keys("win+right", win.hwnd));
      default: {
        // "move": to the named screen, else to the next one.
        const screens = this.ports.screens();
        let dest: ScreenInfo | undefined;
        if (screenNumber !== undefined) {
          dest = this.screenNumbered(screenNumber);
        } else {
          const here = this.screenOf(win);
          const at = here ? screens.indexOf(here) : -1;
          dest = screens[(at + 1) % screens.length];
        }
        if (!dest) throw new Stop("not_found");
        return this.moveTo(s, win, dest);
      }
    }
  }
}
