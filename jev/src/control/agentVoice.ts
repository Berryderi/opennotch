// The PC agent inside a voice control session (brief agent-wire, 2026-11-12): one request at a time, from the phrase
// the planner refused to the pill at the end. It tells the model about the PC (screens, open windows), shows each
// stage in fixed words, asks "confirm" for a permanent call with the exact thing that will run, and stops at once on
// "stop", a mouse move or control turning off. The loop (src/core/agent/loop.ts) decides what needs a confirm; this
// file is its ports.
//
// Privacy: what was said, window titles, tool results and the model's answer go to the pill only. The log gets
// counts, tool names, outcome codes and times.
import { contextWindows, pcContext } from "../core/agent/context";
import { APP_NOT_NAMED, appNamed } from "../core/agent/actSteps";
import { askedText, asksOwner, type Exchange, FOLLOW_UP_MS, followUpChoices, followUpRoute, followUpText, type FollowUpStep, resolveChoices } from "../core/agent/followUp";
import { closeConfirmText, confirmText, type DeclineReason, readingMs, resultPill, type ResultPill, sendConfirmText, workingText } from "../core/agent/describe";
import { AGENT_LIMITS, type AgentLimits, type AgentResult, type AgentStep, type BrainTurn, type ConfirmAnswer, runAgent, type ToolBrain, type ToolCall } from "../core/agent/loop";
import type { ToolResult, ToolRunner } from "../core/agent/readTools";
import { refusalFor } from "../core/agent/refuse";
import { ROUTED_ONLY_TOOLS, routeTools } from "../core/agent/router";
import { type FrontWindow, sendNeedsConfirm, TEXT_READS } from "../core/agent/sends";
import { TOOLS } from "../core/agent/tools";
import { ANSWER_WAIT_MS, type Executor, MOUSE_MOVED_PX } from "../core/control/executor";
import { MAX_LONG_PILL_CHARS } from "../core/control/pageProtocol";
import type { ControlHelper, ControlHelperPort } from "../core/control/helper";
import type { PillTone } from "../core/control/pageProtocol";
import { REFUSALS } from "../core/control/safety";
import { CLEAR_KEY, escClearsLine, isTerminal, RUN_KEY, runLineAsk } from "../core/control/terminals";
import type { ScreenInfo } from "../core/control/screens";
import type { Point } from "../core/screen/point";
import type { Logger } from "../core/log";
import { pickWindowToClose } from "../core/agent/permRules";
import { type AgentSlots, composeRunner, type RunnerSlot } from "./agentRunner";

/** How often the pointer is read while the agent works: a move ends it within this, plus one helper round trip. */
export const MOUSE_POLL_MS = 250;
/** Tools that only read: they never arm the mouse watch. A tool not in the list counts as acting. */
const READ_TOOLS: ReadonlySet<string> = new Set(TOOLS.filter((t) => t.risk === "read").map((t) => t.name));
const THINKING = "Thinking…";
const NOT_CONFIRMED = "that was not confirmed.";
const STOPPED = "stopped.";
/** Said with the reply when a picture of the screen went to the model for this request. */
const LOOKED = "I looked at your screen.";
/** What the model hears when a call could not even be shown for "confirm" (the loop's `{ refused }` answer). */
const CANT_SHOW: Readonly<Record<"too_long" | "unshowable", string>> = {
  too_long: "too long to show: use a shorter command or a named tool",
  unshowable: "it can't be shown exactly (line breaks, hidden characters, or doubled or unusual spaces): write it without them, or tell the owner you can't",
};
const callKey = (call: ToolCall): string => JSON.stringify([call.name, call.args]);
/** This request, or an earlier one whose question it answers, sent a picture of the screen. */
const sawScreen = (req: Request): boolean => req.carriedLook || req.ran.some((s) => s.call?.name === "look_at_screen");
/** press_keys' chord as the act runner reads it (actSteps.ts): lower case, no spaces. */
const keysOf = (args: unknown): string => String((args as { keys?: unknown }).keys).toLowerCase().replace(/\s+/g, "");
/** What the model hears when Enter in a terminal has no line this request can show. */
const TERMINAL_LINE =
  "Enter in a command window needs a line this request typed: press_keys escape, then type_text, then press_keys enter, with nothing else in between (Esc empties the line in PowerShell and cmd only, so elsewhere Enter can't be pressed); nothing was run.";

/**
 * The agent's brain. takeNote: a line for the request that just ended (the cloud brain's "used the local model" or
 * why the cloud failed), shown with its pill; read once, at the end.
 */
export type AgentBrain = ToolBrain & { takeNote?(): string | null };

/** What main gives the voice controller to run the agent (VoiceControllerDeps.agent). */
export interface VoiceAgentDeps {
  brain: AgentBrain;
  /** The tool runners for one voice session, on its control helper. */
  slots(helper: ControlHelper, executor: Executor): AgentSlots;
  /** Whether read_file asks before reading this path (secretNames.ts readAsks). */
  readAsks(path: string): boolean | Promise<boolean>;
}

export interface AgentDriverPorts {
  brain: AgentBrain;
  /** The runners, and the act runner's start-of-request call (newRequest clears its window pin). */
  slots: AgentSlots;
  /** Whether read_file asks before reading this path. A throw asks. */
  readAsks(path: string): boolean | Promise<boolean>;
  helper: Pick<ControlHelperPort, "windows" | "pointer">;
  screens(): ScreenInfo[];
  /** The session executor's running total of time spent on its questions (loop.ts, AgentPorts.askedMs). */
  askedMs?(): number;
  every(ms: number, fn: () => void): () => void;
  after(ms: number, fn: () => void): () => void;
  now(): number;
  log: Logger;
  /** `status` changed: redraw the pill. */
  changed(): void;
  /** The request is over: show this pill for `ms`. Not called when control turned off. */
  finished(pill: ResultPill & { ms: number }): void;
  limits?: AgentLimits;
}

export interface AgentStatus {
  text: string;
  tone: PillTone;
  long: boolean;
}

/**
 * A permanent runner that runs only the call approved just before it, once: a "confirm" counts for the exact thing
 * shown. The loop already asks before every permanent call; this keeps that true even if the loop changes.
 */
export function gatePermanent(slot: RunnerSlot): { slot: RunnerSlot; approve(call: ToolCall): void } {
  let approved: string | null = null;
  const key = (name: string, args: unknown): string => JSON.stringify([name, args]);
  return {
    approve: (call) => {
      approved = key(call.name, call.args);
    },
    slot: {
      tools: slot.tools,
      run: async (name, args) => {
        const ok = approved !== null && approved === key(name, args);
        approved = null;
        return ok ? slot.run(name, args) : { ok: false, reason: NOT_CONFIRMED };
      },
    },
  };
}

/** One request's state; a stopped one is dropped, and anything late from it is ignored. */
interface Request {
  abort: AbortController;
  done: boolean;
  started: number;
  /** What ran so far, for the pill when it is stopped before the loop returns. */
  ran: AgentStep[];
  /** Every call that reached a runner, with its result: kept with a question the request ends on (followUp.ts). */
  trail: FollowUpStep[];
  /** An earlier request in this chain of follow-ups brought text in (TEXT_READS): carried through every question. */
  carriedRead: boolean;
  /** An earlier request in this chain looked at the screen and only asked: still to be said. */
  carriedLook: boolean;
  /** The phrase that started it. */
  say: string;
  heard: string;
  asked: number;
  approved: number;
  declined: DeclineReason | null;
  pending: { settle(yes: boolean, why: DeclineReason | "stopped"): void } | null;
  /** Tool runs going on: the mouse watch does not look then (a click moves the pointer itself). */
  inTool: number;
  /** Changes at each tool's start and end: a pointer reading taken across one is dropped. */
  epoch: number;
  baseline: Point | null;
  /**
   * The mouse watch counts only once the agent has acted on the PC (a tool that is not a read): while it thinks, reads
   * or answers, the owner's hand on the mouse is not a "stop" (his log, 2026-11-26 02:56:46: four requests in a row
   * stopped at the first look, ~260 ms in, before any tool ran).
   */
  armed: boolean;
  stopWatch: () => void;
  /**
   * The last call found to be a send, and the front window it would go to: the confirm words name them, and on a yes
   * the act runner may send to that window (its handle and title) for that call only.
   */
  send: { key: string; front: FrontWindow | null; window: { hwnd: number; title: string } | null } | null;
  /** The window in front when the last call was checked (isSend, which runs before every type_text and press_keys). */
  callFront: { hwnd: number; process: string } | null;
  /**
   * A terminal's command line as this request made it (follow-up 2, item 4): unknown (text null) until the request
   * empties it with Esc where that works, then what type_text added. Its Enter's confirm shows it (askConfirm).
   */
  line: { hwnd: number; text: string | null } | null;
}

/** The earlier exchange's calls that brought text in (sends.ts TEXT_READS), as calls: none for a fresh request. */
function earlierReads(earlier: Exchange | null, carriedRead: boolean): ToolCall[] {
  const reads = (earlier?.steps ?? []).filter((s) => TEXT_READS.has(s.name)).map((s) => ({ name: s.name, args: {} }));
  // A read from further back in the chain of follow-ups is no longer a step of the last exchange: stand in for it.
  return carriedRead && reads.length === 0 ? [{ name: "read_file", args: {} }] : reads;
}

export class AgentDriver {
  /** The tools that have a runner, plus answer: agent-guards' "tools offered" argument to runAgent takes this. */
  readonly offered: readonly string[];
  private readonly run: ToolRunner;
  private readonly approve: (call: ToolCall) => void;
  private req: Request | null = null;
  /** The window close_window's confirm showed, for the one call it was shown for. */
  private shownClose: { key: string; hwnd: number; title: string } | null = null;
  private current: AgentStatus | null = null;
  /** The last request, when it ended asking the owner something, and when (issue #27). Used once, within FOLLOW_UP_MS. */
  private question: { exchange: Exchange; at: number; read: boolean; looked: boolean } | null = null;

  constructor(private readonly ports: AgentDriverPorts) {
    const gate = ports.slots.permanent ? gatePermanent(this.closeOnlyWhatWasShown(ports.slots.permanent)) : null;
    const composed = composeRunner({ ...ports.slots, ...(gate ? { permanent: gate.slot } : {}) });
    this.offered = composed.offered;
    this.run = composed.run;
    this.approve = gate ? gate.approve : () => {};
  }

  get busy(): boolean {
    return this.req !== null;
  }

  get awaitingConfirm(): boolean {
    return this.req?.pending != null;
  }

  /** The pill while a request is going: a stage, or the exact thing waiting for "confirm". */
  get status(): AgentStatus | null {
    return this.req ? this.current : null;
  }

  /**
   * The question the last request ended on, while it waits for an answer (FOLLOW_UP_MS): the next phrase is shown to
   * the model with it. Null when there is none, or its time is up.
   */
  get asking(): string | null {
    const q = this.question;
    if (q === null) return null;
    if (this.ports.now() - q.at > FOLLOW_UP_MS) {
      this.question = null;
      return null;
    }
    return q.exchange.question;
  }

  /** The pill while a question waits ("Jev asked: ..."), or null. */
  get askingText(): string | null {
    const q = this.asking;
    return q === null ? null : askedText(q);
  }

  /** Drops a waiting question: the next phrase is a new request. */
  forget(): void {
    this.question = null;
  }

  /**
   * Starts on `say` (the phrase the planner refused). The caller makes sure nothing else is going. A question the last
   * request asked, still in its time, comes along once: the model sees it with the new phrase.
   */
  start(say: string): void {
    const earlier = this.asking !== null ? this.question!.exchange : null;
    const carriedRead = this.asking !== null ? this.question!.read : false;
    const carriedLook = this.asking !== null ? this.question!.looked : false;
    this.stop("off");
    const req: Request = {
      abort: new AbortController(),
      done: false,
      started: this.ports.now(),
      ran: [],
      trail: [],
      carriedRead,
      carriedLook,
      say,
      // What the owner said, with the request a follow-up answers.
      heard: earlier ? `${earlier.say} ${say}` : say,
      asked: 0,
      approved: 0,
      declined: null,
      pending: null,
      inTool: 0,
      epoch: 0,
      baseline: null,
      armed: false,
      stopWatch: () => {},
      send: null,
      callFront: null,
      line: null,
    };
    this.req = req;
    this.ports.slots.newRequest?.(earlier?.steps);
    // A request the loop refuses before the model (refuse.ts) never thinks: its sentence is the only pill.
    if (refusalFor(say) === null) this.show(req, THINKING, "doing");
    this.watchMouse(req);
    void this.go(req, say, earlier);
  }

  /** Voice "confirm": the waiting call goes ahead. False when nothing waits. */
  confirm(): boolean {
    const pending = this.req?.pending;
    if (!pending) return false;
    pending.settle(true, "no");
    return true;
  }

  /** Voice "no" or "cancel": the waiting call does not run; the agent goes on without it. False when nothing waits. */
  decline(): boolean {
    const pending = this.req?.pending;
    if (!pending) return false;
    pending.settle(false, "no");
    return true;
  }

  /** Ends the request at once; a waiting confirm closes as no. "off": control turned off, so no pill. */
  stop(by: "voice" | "mouse" | "off"): void {
    this.question = null;
    const req = this.req;
    if (!req) return;
    req.pending?.settle(false, "stopped");
    this.end(req);
    req.abort.abort();
    this.ports.log.info("voice_agent", { outcome: "stopped", by, ran: req.ran.length, asked: req.asked, approved: req.approved, ms: this.ports.now() - req.started });
    if (by === "off") return;
    this.tell(req, resultPill({ outcome: "stopped", steps: req.ran }, { stoppedBy: by }));
  }

  private async go(req: Request, say: string, earlier: Exchange | null): Promise<void> {
    let context = "";
    try {
      // A refused request is answered without the model: the PC is not read for it.
      if (refusalFor(say) === null) {
        const screens = this.ports.screens();
        context = pcContext(screens.length, contextWindows(await this.ports.helper.windows(), screens));
      }
    } catch {
      if (req.done) return;
      this.ports.log.warn("voice_agent_context_failed", {});
      this.end(req);
      this.ports.finished({ text: REFUSALS.helper, tone: "warn", long: false, ms: readingMs(REFUSALS.helper) });
      return;
    }
    if (req.done) return;
    // The tools with a runner, narrowed to the router's groups when it can tell (run B of the phase 3a eval).
    // A phrase that may answer a question keeps the tools that question was about (followUp.ts). When the router can't
    // tell, every tool but the routed-only ones (issue #35), unless this phrase's own words route to one (a follow-up
    // whose first question routed nowhere).
    const own = routeTools(say) ?? [];
    const route = earlier ? followUpRoute(say, earlier.say) : own.length > 0 ? own : null;
    const offered =
      route === null
        ? this.offered.filter((name) => !ROUTED_ONLY_TOOLS.includes(name) || own.includes(name))
        : this.offered.filter((name) => name === "answer" || route.includes(name));
    if (earlier) this.ports.log.info("voice_agent_follow_up", { steps: earlier.steps.length });
    // The question's choices by number and name; their full paths are filled into the calls here, never shown (followUp.ts).
    const choices = earlier ? followUpChoices(earlier) : [];
    const resolved = (turn: BrainTurn): BrainTurn => {
      // In place: the cloud brain knows its own call by identity (claudeToolBrain.ts' append-only conversation).
      if (choices.length > 0 && "call" in turn) turn.call.args = resolveChoices(turn.call.args, choices);
      return turn;
    };
    const result = await runAgent(
      { say, context, signal: req.abort.signal, offered, ...(earlier ? { earlier: followUpText(earlier) } : {}) },
      {
        brain: { next: (r) => (this.show(req, THINKING, "doing"), this.ports.brain.next(r).then(resolved)) },
        run: (name, args) => this.runTool(req, name, args),
        confirm: (call) => this.askConfirm(req, call),
        // A follow-up also carries the earlier request's text reads: the model's own question may quote what it read
        // ("The contract says ... Should I email this to Sam?"), and only these are added, so no other rule changes.
        callNeedsConfirm: (call, tried) => this.isSend(req, call, say, [...earlierReads(earlier, req.carriedRead), ...tried]),
        askedMs: () => this.ports.askedMs?.() ?? 0,
        log: this.ports.log,
        now: () => this.ports.now(),
      },
      this.ports.limits ?? AGENT_LIMITS,
    );
    if (req.done) return; // stopped meanwhile: the stop already showed its pill
    this.end(req);
    this.finish(req, result);
  }

  private finish(req: Request, result: AgentResult): void {
    const ran = result.steps.filter((s) => s.status === "ran").length;
    this.ports.log.info("voice_agent", { outcome: result.outcome, calls: result.steps.length, ran, asked: req.asked, approved: req.approved, ms: this.ports.now() - req.started });
    const note = this.ports.brain.takeNote?.() ?? null;
    let pill = resultPill(result, { ...(req.declined ? { declined: req.declined } : {}), ...(note !== null ? { note } : {}) });
    const answer = result.outcome === "answered" ? (result.answer ?? "") : "";
    if (asksOwner(answer)) {
      // A question: the next phrase, within FOLLOW_UP_MS, is shown to the model with this exchange (issue #27).
      // The taint of a read survives any number of questions: a later question may quote what an earlier one read.
      const read = req.carriedRead || req.trail.some((t) => TEXT_READS.has(t.name));
      this.question = { exchange: { say: req.say, steps: req.trail, question: answer }, at: this.ports.now(), read, looked: sawScreen(req) };
      // When the pill is the question itself (nothing ran, no note), it says Jev is waiting for an answer.
      if (pill.text === resultPill({ outcome: "answered", answer, steps: [] }).text) pill = { text: askedText(answer), tone: "info", long: true };
    }
    this.tell(req, pill, asksOwner(answer));
  }

  /** `asking`: the pill is a question, which stays exactly as asked (a tap names it); the note waits for the answer. */
  private tell(req: Request, result: ResultPill, asking = false): void {
    const looked = !asking && sawScreen(req);
    const pill = looked ? { ...result, text: `${LOOKED} ${result.text}`.slice(0, MAX_LONG_PILL_CHARS), long: true } : result;
    this.ports.finished({ ...pill, ms: readingMs(pill.text) });
  }

  private async runTool(req: Request, name: string, args: unknown): Promise<ToolResult> {
    if (req.done) return { ok: false, reason: STOPPED };
    this.show(req, workingText(name), "doing");
    req.inTool += 1;
    req.epoch += 1;
    let result: ToolResult;
    try {
      // A stop does not wait for this: stop() has already ended the request and shown its pill; when a slow tool
      // returns, the loop sees the abort and ends without asking the model again. (composeRunner never rejects.)
      // open_with picks a program: only one the owner named (a .txt's usual program is what open uses).
      const unnamed = name === "open_with" && !appNamed(String((args as { app?: unknown } | null)?.app ?? ""), req.heard);
      result = unnamed ? { ok: false, reason: APP_NOT_NAMED } : await this.run(name, args);
    } finally {
      req.inTool -= 1;
      req.epoch += 1;
      // The tool may have moved the pointer (a click): the next reading is the new place to watch from.
      req.baseline = null;
      if (!READ_TOOLS.has(name)) req.armed = true;
    }
    this.trackLine(req, name, args, result.ok);
    if (!req.done) req.trail.push({ name, args, result: result.ok ? result.text : `error: ${result.reason}` });
    if (result.ok && !req.done) req.ran.push({ call: { name, args: args as Record<string, unknown> }, status: "ran", brainMs: 0 });
    return result;
  }

  /**
   * After a call ran (or failed): the command line of the terminal it went to. Only type_text, Esc (in shells where it
   * empties the line) and Enter keep it known; any other acting call, a failure, or a call whose window is not known
   * makes it unknown (a click moves the cursor, a scroll to the top sends ctrl+home, which deletes in PowerShell).
   */
  private trackLine(req: Request, name: string, args: unknown, ok: boolean): void {
    if (READ_TOOLS.has(name)) return;
    const front = req.callFront;
    req.callFront = null;
    if (front === null || !isTerminal(front) || !ok) {
      req.line = null;
      return;
    }
    const known = req.line?.hwnd === front.hwnd ? req.line.text : null;
    let text: string | null = null;
    if (name === "type_text") text = known === null ? null : known + String((args as { text: unknown }).text);
    else if (name === "press_keys") {
      const keys = keysOf(args);
      if (keys === RUN_KEY || (keys === CLEAR_KEY && escClearsLine(front))) text = "";
    }
    req.line = { hwnd: front.hwnd, text };
  }

  /**
   * The loop's callNeedsConfirm: does read_file ask before this file, or would this read or undoable call send
   * something from the window in front right now? A failed window read counts as yes (the loop also takes a throw as
   * yes).
   */
  private async isSend(req: Request, call: ToolCall, say: string, earlier: readonly ToolCall[]): Promise<boolean> {
    // Not a send: req.send stays unset, so the question is the plain "Read <path>" and no window is named.
    if (call.name === "read_file") return this.ports.readAsks(String(call.args.path ?? ""));
    let front: FrontWindow | null;
    let window: { hwnd: number; title: string } | null;
    try {
      const win = (await this.ports.helper.windows()).find((w) => w.foreground && !w.minimized);
      front = win ? { process: win.process, title: win.title } : null;
      window = win ? { hwnd: win.hwnd, title: win.title } : null;
      req.callFront = win ? { hwnd: win.hwnd, process: win.process } : null;
    } catch {
      req.send = null;
      req.callFront = null;
      return true;
    }
    // No window in front: where a key press or a click lands is unknown, so it asks (security review, 2026-11-13).
    const unknownTarget = front === null && (call.name === "press_keys" || call.name === "click");
    const yes = unknownTarget || sendNeedsConfirm(call, front, say, earlier);
    req.send = yes ? { key: callKey(call), front, window } : null;
    return yes;
  }

  private async askConfirm(req: Request, call: ToolCall): Promise<ConfirmAnswer> {
    if (req.done) return false;
    const send = req.send?.key === callKey(call) ? req.send : null;
    req.send = null;
    let shown: ReturnType<typeof confirmText>;
    if (call.name === "close_window") {
      // The owner confirms a window, not the model's words: the one window they pick now, or no confirm at all.
      const picked = await this.pickToClose(call.args.window);
      if (req.done) return false;
      if (!picked.ok) {
        this.ports.log.info("voice_agent_confirm", { tool: call.name, answer: "no_window" });
        return { refused: picked.reason };
      }
      this.shownClose = { key: callKey(call), hwnd: picked.window.hwnd, title: picked.window.title };
      shown = { ok: true, text: closeConfirmText(picked.window) };
    } else if (send?.front && send.window && isTerminal(send.front) && call.name === "press_keys" && keysOf(call.args) === RUN_KEY) {
      // Enter in a terminal runs the line: the owner confirms the exact line, or nothing is asked or run.
      const line = req.line?.hwnd === send.window.hwnd ? req.line.text : null;
      if (line === null || line.trim() === "") {
        this.ports.log.info("voice_agent_confirm", { tool: call.name, answer: "terminal_line" });
        return { refused: TERMINAL_LINE };
      }
      const ask = runLineAsk(send.front, line);
      shown = ask === null ? { ok: false, reason: "too_long" } : { ok: true, text: ask };
    } else shown = send ? sendConfirmText(call, send.front) : confirmText(call);
    if (!shown.ok) {
      // Nobody was asked: the model hears why (not "the owner said no"), and the pill says it too.
      req.declined = shown.reason;
      this.ports.log.info("voice_agent_confirm", { tool: call.name, answer: shown.reason });
      return { refused: CANT_SHOW[shown.reason] };
    }
    const answer = await this.waitForAnswer(req, call, shown.text);
    // The act runner checks again at the press or click, on the window it sends to: only the one shown here, for this
    // call, once (follow-up 4.3). With no window shown (none was in front) nothing is handed over.
    if (answer === true && send?.window) this.ports.slots.confirmedWindow?.(call, send.window);
    return answer;
  }

  /** The window close_window's words pick right now (permRules), or why there is none. */
  private async pickToClose(words: unknown): Promise<ReturnType<typeof pickWindowToClose>> {
    try {
      return pickWindowToClose(await this.ports.helper.windows(), typeof words === "string" ? words : "");
    } catch {
      return { ok: false, reason: "The open windows can't be read right now, so nothing was closed." };
    }
  }

  /**
   * The permanent runner, with close_window held to the window shown in its confirm: the words must still pick that
   * same window (handle and title) when it runs, or nothing is closed. The runner is then handed that window and closes
   * only its handle, checking it again itself (follow-up 5.3).
   */
  private closeOnlyWhatWasShown(slot: RunnerSlot): RunnerSlot {
    return {
      tools: slot.tools,
      run: async (name, args) => {
        if (name !== "close_window") return slot.run(name, args);
        const shown = this.shownClose;
        this.shownClose = null;
        if (!shown || shown.key !== callKey({ name, args: args as Record<string, unknown> })) return { ok: false, reason: NOT_CONFIRMED };
        const now = await this.pickToClose((args as Record<string, unknown>).window);
        if (!now.ok || now.window.hwnd !== shown.hwnd || now.window.title !== shown.title) {
          return { ok: false, reason: "the window changed after it was shown, so nothing was closed." };
        }
        // The runner closes this handle and nothing else, and checks it again itself (follow-up 5.3).
        this.ports.slots.windowToClose?.({ name, args: args as Record<string, unknown> }, { hwnd: shown.hwnd, title: shown.title });
        return slot.run(name, args);
      },
    };
  }

  private waitForAnswer(req: Request, call: ToolCall, text: string): Promise<ConfirmAnswer> {
    return new Promise<ConfirmAnswer>((resolve) => {
      if (req.done) return resolve(false);
      req.asked += 1;
      const settle = (yes: boolean, why: DeclineReason | "stopped"): void => {
        if (req.pending !== pending) return;
        req.pending = null;
        stopTimer();
        this.ports.log.info("voice_agent_confirm", { tool: call.name, answer: yes ? "yes" : why });
        if (yes) {
          req.approved += 1;
          this.approve(call);
        } else if (why !== "stopped") {
          req.declined = why;
        }
        if (!req.done) this.show(req, THINKING, "doing");
        resolve(yes);
      };
      const pending = { settle };
      // Time to read the whole thing, then the usual time to answer; no answer is a no.
      const stopTimer = this.ports.after(ANSWER_WAIT_MS + readingMs(text), () => settle(false, "timeout"));
      req.pending = pending;
      this.show(req, text, "warn", true);
    });
  }

  /** Reads the pointer every MOUSE_POLL_MS between tool runs; farther than MOUSE_MOVED_PX from where it was stops the request. */
  private watchMouse(req: Request): void {
    let reading = false;
    const look = (): void => {
      if (req.done || !req.armed || req.inTool > 0 || reading) return;
      reading = true;
      const epoch = req.epoch;
      this.ports.helper.pointer().then(
        (at) => {
          reading = false;
          if (req.done || req.inTool > 0 || req.epoch !== epoch) return;
          if (req.baseline === null) req.baseline = at;
          else if (Math.hypot(at.x - req.baseline.x, at.y - req.baseline.y) > MOUSE_MOVED_PX && this.req === req) this.stop("mouse");
        },
        () => {
          reading = false; // the helper's own failure shows elsewhere; the watch tries again next time
        },
      );
    };
    look();
    req.stopWatch = this.ports.every(MOUSE_POLL_MS, look);
  }

  private show(req: Request, text: string, tone: PillTone, long = false): void {
    if (req.done || this.req !== req) return;
    const was = this.current;
    if (was && was.text === text && was.tone === tone && was.long === long) return;
    this.current = { text, tone, long };
    this.ports.changed();
  }

  /** The request is no longer the driver's: busy and the status clear now, whatever its loop is still doing. */
  private end(req: Request): void {
    if (req.done) return;
    req.done = true;
    req.stopWatch();
    if (this.req === req) {
      this.req = null;
      this.current = null;
    }
  }
}
