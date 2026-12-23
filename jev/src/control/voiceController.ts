// Runs one voice control session in main: overlays (microphone page on screen 1, draw pages on the others), the control
// helper, the utterance listener, grammar -> local AI planner -> executor, idle / lock / display changes. Everything with
// a side effect is injected (main.ts builds the real ones), so this file imports neither electron nor the network.
//
// Privacy: what was said, window titles and element names are shown in the pill (on the user's own screen) and never
// logged. Logs carry fixed event names, counts, timings and outcome codes.
import { SAMPLE_RATE } from "../core/voice";
import type { Brain, BrainStatus } from "../core/control/brain";
import { Executor, type ControlUi, type OpenResult } from "../core/control/executor";
import { isRepeatRequest, needsCurrentScreen, parseCommand, typeIntoWindow, type GrammarContext } from "../core/control/grammar";
import { groundWithBrain, matchByName, type GroundResult } from "../core/control/ground";
import { ControlHelper, type HelperProcess, type UiElement } from "../core/control/helper";
import { UtteranceListener, type Utterance } from "../core/control/listener";
import { MAX_BANNER_CHARS, MAX_LONG_PILL_CHARS, MAX_PILL_CHARS, parseControlAudio, parseControlError, type ControlDrawPayload, type ControlMainToPage, type ControlPageToMain, type PillTone } from "../core/control/pageProtocol";
import { namedCloseTarget, planWithBrain } from "../core/control/planner";
import { REFUSALS } from "../core/control/safety";
import { runningWindow } from "../core/control/windowMatch";
import type { ScreenInfo } from "../core/control/screens";
import type { Meta, Parsed, Step } from "../core/control/steps";
import { normalise, typedPlaceholder } from "../core/control/text";
import type { CursorCommand } from "../core/screen/commands";
import { contains, sameRects, type Rect } from "../core/screen/displays";
import type { Point } from "../core/screen/point";
import { scrubError, scrubReply } from "../core/screen/scrub";
import type { Logger } from "../core/log";
import { modelBytes } from "../core/voiceModel";
import { AgentDriver, type VoiceAgentDeps } from "./agentVoice";
import { isFileRequest } from "../core/agent/router";
import { readingMs } from "../core/agent/describe";

/** How often the idle timeout and the pill's message expiry are checked while voice control is on. */
const TICK_MS = 1000;
/** A message in the pill (what was heard, a result) goes back to the usual line after this, unless a run is going. */
const MESSAGE_MS = 5000;
/** Each screen shows its number this long when voice control starts. */
const BANNER_MS = 2000;
/** What was heard is shown cut to this many characters. */
const HEARD_CHARS = 100;

const LISTENING_PILL = "Listening · say help";
/** Voice control started by a phone command (OpenNotch): the PC microphone stays off. */
const PHONE_ONLY_PILL = "Phone commands · PC mic off";
const BYTES_PER_MB = 1_000_000;
const DOWNLOADING_PILL = `Downloading the speech model (${Math.round(modelBytes() / BYTES_PER_MB)} MB)…`;
const STARTING_PILL = "Starting up, one moment";
const WORKING_PILL = "Working it out…";
const NOTHING_TO_CONFIRM = "Nothing is waiting for a yes";
const NOTHING_TO_REPEAT = "Nothing to repeat yet";
const SAY_A_NUMBER = "Say a number, or stop";
const SAY_CONFIRM = "Say confirm, or no";
const SPEECH_FAILED = "Couldn't download the speech model. Check the internet connection, then try again.";
/** What a phrase that needs the AI is told when there is none; "off" is the owner's own choice and keeps the usual words. */
const NO_AI_TEXT: Partial<Record<string, string>> = {
  unreachable: "Only simple commands work: the PC's AI isn't running. Start Ollama, or add a Claude key.",
  model_missing: "Only simple commands work: Ollama lacks the model. On the PC: ollama pull qwen3:8b",
};
const OVERLAY_FAILED = "The voice control overlay stopped.";
const HELPER_FAILED = "The control helper stopped.";
const MIC_FAILED = "Couldn't start the microphone.";
const AGENT_BUSY = "Still working on that · say stop to cancel";
/** inject(): the OpenNotch bridge's hard limit for one command, and how often a running one is checked. */
const INJECT_LIMIT_MS = 20_000;
const INJECT_POLL_MS = 100;
/** A command still running after INJECT_LIMIT_MS is waited for this long, then stopped. */
const LATE_LIMIT_MS = 5 * 60_000;
const TOOK_TOO_LONG = "That took more than five minutes, so I stopped it.";
const INJECT_NOT_ON = "Voice control couldn't start.";
const INJECT_BUSY = "Another spoken command is still running.";
const INJECT_NO_WORDS = "I didn't catch any words in that.";
const INJECT_UNREADABLE = "Couldn't turn that audio into words.";
const INJECT_NOT_TAKEN = "That wasn't taken as a command.";
const INJECT_STILL_WORKING = "Still working on that.";
const INJECT_TURNED_OFF = "Voice control turned off.";
const INJECT_NOT_OPEN = "That question isn't open any more.";
/** Only a clip this short can be a stop: the longest stop phrase ("never mind") takes about a second to say. */
const MAX_STOP_SECONDS = 3;
const STOP_TOO_LATE = "That had already finished.";
const DECLINED_ONE = "Said no to that step. The rest carries on.";
const LOCKED_AS_ASKED = "The PC is locked now.";
/** What the phone is told when voice control went off by itself under its command, by turnOff's reason. */
const BROKE_OFF: Readonly<Record<string, string>> = {
  helper_exit: "The control helper stopped, so that didn't finish. Try it again.",
  helper_failed: "The control helper stopped, so that didn't finish. Try it again.",
  displays: "A screen changed, so I stopped. Try it again.",
  locked: "The PC locked, so I stopped. Unlock it and try again.",
};
const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth"] as const;
/** "type my name": only words the user says are typed, so the pill asks for the words themselves. */
const PLACEHOLDER_PILL = "I only type the words you say: say them, like “type hello”";
/**
 * While the agent asks to confirm, these answer "no" to that one call and the agent goes on without it. Every other
 * phrase the grammar reads as "stop" ("stop", "abort", "never mind", a mishearing) stops the agent: the safer default.
 */
const AGENT_DECLINE: ReadonlySet<string> = new Set(["no", "nope", "no thanks", "cancel", "cancel it"]);

export type VoiceOverlayRole = "audio" | "draw";

/** One overlay window. `scale`: physical px per DIP on its display (the page draws in DIP); 1 when absent. */
export interface VoiceOverlayPort {
  send<K extends keyof ControlMainToPage>(channel: K, payload: ControlMainToPage[K]): void;
  /** Messages from this overlay's own page only. The payload is untrusted until validated. */
  on(channel: keyof ControlPageToMain, listener: (raw: unknown) => void): void;
  /** Destroys the window. */
  close(): void;
  readonly scale?: number;
}

/** What inject() hands back: what was heard, every text shown to the user for it, and whether it went through. */
export interface InjectResult {
  heard: string;
  replies: string[];
  ok: boolean;
  /** For a "stop" only: it ended the command, only said no to one step of it, or came after it had finished. */
  stop?: "stopped" | "declined" | "late";
  /** Still running when this was answered: the whole answer. The command stays the running one until it resolves. */
  later?: Promise<InjectResult>;
}

/** The texts say() shows while an injected command runs. */
interface Capture {
  /** The pill that echoes what was heard: the caller already has it as `heard`. */
  echo: string;
  replies: string[];
  /** A warning pill was shown: the command was refused or failed. */
  warned: boolean;
  /** A stop ended this command. */
  stopped?: boolean;
}

export type VoiceBrain = Brain & { status(): Promise<BrainStatus>; warm(): Promise<void>; unload(): Promise<void> };

export interface VoiceControllerDeps {
  log: Logger;
  /** The user's profile folder: never shown or logged in an error. */
  profileDir: string;
  now(): number;
  /** Calls `fn` every `ms` until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
  /** Calls `fn` once after `ms`, unless the returned function is called first. */
  after(ms: number, fn: () => void): () => void;
  /** `gazeHotkey`, for messages. */
  hotkey: string;
  /** `controlIdleMs(config)`. */
  idleMs: number;
  /** Head mode: the head pointer is on too, so grammar knows pointer phrases ("click it") go to it. */
  head: boolean;
  /** Every display now, numbered (screen 1 is the main one), in physical px. */
  screens(): ScreenInfo[];
  /** The audio page is always created first, on screen 1: its window sets the shared session's rules. `onFailed`: the page did not load or its renderer died. */
  createOverlay(screen: ScreenInfo, role: VoiceOverlayRole, onFailed: (error: string) => void): VoiceOverlayPort;
  spawnHelper(): HelperProcess;
  transcribe(samples: Float32Array): Promise<string>;
  /** `warm`: starts loading the model, so the first command is not kept waiting for it. */
  speechModel: { ready(): boolean; download(): Promise<void>; warm?(): void };
  /** The local AI; null when the user switched it off. */
  brain: VoiceBrain | null;
  open(what: string, pick?: number): Promise<OpenResult>;
  openFile(path: string, folder: boolean): Promise<OpenResult>;
  /** Head mode: acts where the head pointer was before the phrase began; false when it is not ready. */
  pointerCommand?(command: CursorCommand, heardAt: number): boolean;
  /** Head mode: a spoken "stop" also drops a click that is waiting on its cue. */
  cancelPointerCue?(): void;
  showHelp(): void;
  /** The launcher bar is showing: what the user says is meant for it. */
  barVisible(): boolean;
  /** Voice control went from off to on or back (the tray's check mark). */
  onChange(on: boolean): void;
  /** Says why voice control turned off with an error, somewhere that outlives the overlays (the tray's balloon). */
  notify(text: string): void;
  /** Optional: commands must start with this word. Null: every phrase is a command. */
  wakeWord: string | null;
  /**
   * The PC agent (config `voiceAgent`): takes a phrase the planner refused. Absent or null: today's behaviour, where
   * such a phrase is "I didn't understand that". Read at each turn-on.
   */
  agent?: VoiceAgentDeps | null;
  /**
   * Claude answers now (a key saved, under today's cap, reachable): every phrase goes straight to the agent, skipping
   * the grammar and the local planner. Answers to what is going on stay local (stop, confirm, a number for a choice on
   * screen, "say that again"). Absent or false: today's routing. Asked for each phrase.
   */
  agentFirst?: () => boolean;
}

interface Overlay {
  port: VoiceOverlayPort;
  screen: ScreenInfo;
  ready: boolean;
}

/** One session, from turning on to turning off. Late callbacks from an ended one are ignored. */
interface Session {
  screens: ScreenInfo[];
  overlays: Map<number, Overlay>;
  helper: ControlHelper;
  helperReady: boolean;
  executor: Executor;
  listener: UtteranceListener | null;
  /** The speech model is in and the microphone may open. */
  listening: boolean;
  /** The PC microphone is used. False when a phone command turned voice control on: only the phone's words count. */
  micOn: boolean;
  brainReady: boolean;
  /** Why it isn't, in words for the person; null while ready or not known yet. */
  brainProblem: string | null;
  /** The phrase (by `seq`) the last look at the AI was for: one look per phrase. */
  brainLookedFor: number;
  /** The brain's status check has come back, either way: until then "not ready" only means "not known yet". */
  brainChecked: boolean;
  /** The brain was asked to load, so it is asked to unload. */
  brainTouched: boolean;
  stopTick: () => void;
  stopTimers: Set<() => void>;
  /** `long`: an agent answer, which wraps instead of being cut. */
  message: { text: string; tone: PillTone; until: number; long?: boolean } | null;
  /** The PC agent for this session; null when the setting is off. */
  agent: AgentDriver | null;
  /** The agent's last result pill, for "say that again" (item 6). */
  lastAnswer: { text: string; tone: PillTone; long: boolean; ms: number } | null;
  /** The executor's last pill: while it waits for an answer, that is the question (follow-up 2, item 1). */
  ask: { text: string; tone: PillTone } | null;
  speaking: boolean;
  cue: { rect: Rect; ms: number; id: number } | null;
  badges: { n: number; rect: Rect }[];
  /** Screen numbers whose banner is showing. */
  banners: Set<number>;
  /** Counts utterances: a plan from the AI that comes back after a newer utterance (or a "stop") is dropped. */
  seq: number;
  /** The AI is working on a plan, or the helper is asked which screen "the other screen" is. */
  planning: boolean;
  /** The `seq` of the newest request sent to the AI (or the helper): only its answer (or failure) ends `planning`. */
  planSeq: number;
  lastCommandAt: number;
  /** Why it was turned off, once it is. */
  ended?: string;
  /** The last picture sent to each screen, so an unchanged one isn't sent again. */
  drawn: Map<number, string>;
}

/** Whether a phrase answers what the executor waits for: "stop", "confirm" and "off" always; a number for a choice. */
function answersWait(parsed: Parsed | null, waiting: "number" | "confirm"): boolean {
  if (parsed?.kind === "meta") return true;
  return waiting === "number" && parsed?.kind === "steps" && parsed.steps.length === 1 && parsed.steps[0]!.op === "clickNumber";
}

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

export class VoiceController {
  private session: Session | null = null;
  private cueIds = 0;
  /** Set while inject() runs: one injected command at a time. */
  private capture: Capture | null = null;
  /** One early clip is transcribed at a time, to see whether it is a stop. */
  private checkingStop = false;

  constructor(private readonly deps: VoiceControllerDeps) {}

  get on(): boolean {
    return this.session !== null;
  }

  toggle(): void {
    // Started by a phone command (mic off): the shortcut turns the PC microphone on; the next press turns it all off.
    if (this.session && !this.session.micOn) this.micOn(this.session);
    else if (this.session) this.turnOff("toggle");
    else this.turnOn();
  }

  /** On quit: everything off without telling the user why. */
  stop(): void {
    this.turnOff("quit");
  }

  /** The session locked (Win+L): Windows won't let the helper see or drive anything there. */
  locked(): void {
    this.turnOff("locked");
  }

  /**
   * A note from outside any command (an agent timer that came due): shown like any message, long enough to read. A
   * call waiting for "confirm" still comes first (pill()). Off: nothing (the tray balloon tells it then).
   */
  announce(text: string): void {
    const s = this.session;
    if (!s) return;
    // Drawn, not said: say() would put it in a running command's reply too, and the phone gets reminders on their own.
    s.message = { text: clip(text, MAX_LONG_PILL_CHARS), tone: "info", until: this.deps.now() + readingMs(text), long: true };
    this.redraw(s);
  }

  /**
   * A command that arrives as audio from outside (the OpenNotch bridge) instead of the PC's microphone: turns voice
   * control on if it is off, transcribes, and runs the text through onUtterance, the path a microphone phrase takes
   * (grammar, then the AI, then the agent). Collects every text shown to the user until the command is finished (no
   * planning, run or agent pending, or one waiting for "confirm" or a number) or INJECT_LIMIT_MS passes. One at a time.
   */
  async inject(samples: Float32Array): Promise<InjectResult> {
    return this.injectWords(() => this.deps.transcribe(samples));
  }

  /**
   * A tapped answer from the phone's card (#29): "confirm", "no", "stop" or a choice number. It takes the path the
   * same word spoken would take (onUtterance), only without transcribing; the bridge lets nothing else through.
   * `expect` is the exact question the card showed: the word is used only while that is still the open question
   * (checked now and again right before it is acted on). Otherwise nothing runs and the phone gets the question that
   * is open now (or "not open any more"), so a stale card can never answer a newer question.
   */
  async injectText(text: string, expect: string): Promise<InjectResult> {
    if (this.capture) return { heard: "", replies: [INJECT_BUSY], ok: false };
    const s = this.session;
    const still = (): boolean => s !== null && this.session === s && this.asks(s, expect);
    if (!still()) {
      const open = s ? this.openQuestion(s) : null;
      this.deps.log.info("control_inject_stale", { open: open !== null });
      return { heard: text, replies: [open !== null ? this.scrubReply(open) : INJECT_NOT_OPEN], ok: false };
    }
    // A choice on the agent's follow-up question (#27) is said as "the second one": a bare "2" is the executor's
    // number grammar, which would drop the question instead of answering it.
    const said = this.agentAsks(s!) && /^[1-9]$/.test(text) ? `the ${ORDINALS[Number(text) - 1]} one` : text;
    return this.injectWords(async () => said, still);
  }

  /** The agent's follow-up question (#27) is the open one: nothing waits for "confirm" or an executor number. */
  private agentAsks(s: Session): boolean {
    return !s.agent?.awaitingConfirm && !s.executor.awaitingConfirm && !s.executor.awaitingNumber && (s.agent?.asking ?? null) !== null;
  }

  /** The question open right now: the agent's confirm, else the executor's ask, else the agent's follow-up question
   *  ("Jev asked: …", as the phone was shown it), or null. */
  private openQuestion(s: Session): string | null {
    if (this.session !== s) return null;
    if (s.agent?.awaitingConfirm && s.agent.status) return s.agent.status.text;
    if (s.executor.awaitingConfirm || s.executor.awaitingNumber) return s.ask?.text ?? null;
    if (s.agent?.askingText) return s.agent.askingText;
    // Numbers still on the screen: the list that named them can be tapped.
    return s.executor.numbersShown && s.ask?.text.endsWith("Say a number") ? s.ask.text : null;
  }

  /** Is `expect` the open question, as the phone was shown it (whole, or cut to a pill's length)? */
  private asks(s: Session, expect: string): boolean {
    const open = this.openQuestion(s);
    if (open === null) return false;
    const forms = [open];
    if (this.agentAsks(s)) forms.push(s.agent!.asking!); // the question itself, without "Jev asked: "
    const want = this.scrubReply(expect).trim();
    return forms.flatMap((q) => [q, clip(q, MAX_PILL_CHARS), clip(q, MAX_LONG_PILL_CHARS)]).some((q) => this.scrubReply(q).trim() === want);
  }

  /**
   * A phone command that arrives while another runs: only a stop is acted on. A stop is a short clip that is a stop
   * phrase as a whole. null: it is not one (or could not be checked), and the caller treats it as any second command.
   * The stop is for the command that was running when it arrived, never one started since.
   */
  async stopCheck(samples: Float32Array): Promise<InjectResult | null> {
    if (this.checkingStop || samples.length > MAX_STOP_SECONDS * SAMPLE_RATE) return null;
    const running = this.capture;
    this.checkingStop = true;
    let heard: string;
    try {
      heard = (await this.deps.transcribe(samples)).trim();
    } catch (err) {
      this.deps.log.error("control_inject_failed", { stage: "stop_check", error: this.scrub(err) });
      return null;
    } finally {
      this.checkingStop = false;
    }
    const s = this.session;
    if (!s) return null;
    const parsed = parseCommand(this.afterWakeWord(heard) ?? heard, this.grammarContext(s));
    if (parsed?.kind !== "meta" || parsed.meta !== "cancel") return null;
    return this.stopRunning(running, heard);
  }

  /** A tapped "stop" while a command runs: nothing to transcribe. */
  stopTap(): InjectResult {
    return this.stopRunning(this.capture, "stop");
  }

  private stopRunning(running: Capture | null, heard: string): InjectResult {
    // Too late only for the command that was running when the stop arrived. With none then, one that turned up while
    // the stop was being checked was said before it, and is the one meant.
    if (running && this.capture !== running) return { heard, replies: [STOP_TOO_LATE], ok: true, stop: "late" };
    const s = this.session;
    // "cancel" to the agent's question says no to that one step: the command goes on, so don't say it stopped.
    if (s && this.declinesStep(s, heard)) {
      this.onMeta(s, "cancel", heard);
      return { heard, replies: [DECLINED_ONE], ok: true, stop: "declined" };
    }
    if (this.capture) this.capture.stopped = true;
    if (s) this.onMeta(s, "cancel", heard);
    return { heard, replies: [REFUSALS.cancelled], ok: true, stop: "stopped" };
  }

  private async injectWords(words: () => Promise<string>, still?: () => boolean): Promise<InjectResult> {
    if (this.capture) return { heard: "", replies: [INJECT_BUSY], ok: false };
    const capture: Capture = { echo: "", replies: [], warned: false };
    this.capture = capture;
    let running = false;
    try {
      const result = await this.runInjected(words, capture, still);
      if (!result.later) return result;
      running = true;
      return { ...result, later: result.later.finally(() => (this.capture = null)) };
    } finally {
      if (!running) this.capture = null;
    }
  }

  private async runInjected(words: () => Promise<string>, capture: Capture, still?: () => boolean): Promise<InjectResult> {
    const limitAt = this.deps.now() + INJECT_LIMIT_MS;
    const left = (): number => Math.max(0, limitAt - this.deps.now());
    const refused = (heard: string, reply: string): InjectResult => ({ heard, replies: [reply], ok: false });
    if (!this.session) this.turnOn(false); // phone only: the PC microphone stays off (Andrei, 2026-11-29)
    const s = this.session;
    if (!s) return refused("", INJECT_NOT_ON);
    const powerBefore = s.helper.powerAsked;
    let heard: string;
    try {
      heard = (await words()).trim();
    } catch (err) {
      this.deps.log.error("control_inject_failed", { stage: "transcribe", error: this.scrub(err) });
      return refused("", INJECT_UNREADABLE);
    }
    if (heard === "") return refused("", INJECT_NO_WORDS);
    // Everything but the head pointer's commands needs the helper, and a phrase the grammar can't read needs the AI's
    // status: both start in the background at turn-on, and a microphone user takes seconds to speak, so they're ready.
    // A clip being checked for "stop" holds the command too: decodes run one at a time, so the stop's words come after
    // the command's, and a quick command would otherwise be done before the stop landed. A tapped stop ends the wait.
    await this.waitUntil(
      () => this.session !== s || capture.stopped || (!this.checkingStop && s.helperReady && (this.deps.brain === null || s.brainChecked)),
      left(),
    );
    if (this.session !== s) return refused(heard, BROKE_OFF[s.ended ?? ""] ?? INJECT_TURNED_OFF);
    if (capture.stopped) return refused(heard, REFUSALS.cancelled);
    if (still && !still()) return refused(heard, INJECT_NOT_OPEN); // the question changed while this waited
    capture.echo = `“${clip(heard, HEARD_CHARS)}”`;
    const before = s.seq;
    this.onUtterance(s, { text: heard, startedAt: this.deps.now(), endedAt: this.deps.now() });
    // Only a phrase that was acted on counts (a wake word it lacks, the bar, a question still waiting say no).
    const acted = s.seq !== before;
    const finished = acted ? await this.waitUntil(() => this.commandDone(s), left()) : true;
    const answer = (done: boolean): InjectResult => this.injectAnswer(s, capture, { heard, acted, finished: done, powerBefore });
    if (finished) return answer(true);
    const soFar = answer(false);
    const later = this.waitUntil(() => this.commandDone(s), LATE_LIMIT_MS).then((done) => {
      if (done) return answer(true);
      this.stopRunning(capture, "stop");
      const gaveUp = answer(true);
      return { ...gaveUp, replies: [...gaveUp.replies, TOOK_TOO_LONG] };
    });
    return { ...soFar, later };
  }

  /** What the caller is told about the command as it stands: `finished` false adds that it is still working. */
  private injectAnswer(
    s: Session,
    capture: Capture,
    { heard, acted, finished, powerBefore }: { heard: string; acted: boolean; finished: boolean; powerBefore: number },
  ): InjectResult {
    const replies = [...capture.replies];
    const asking = this.session === s && s.agent?.awaitingConfirm ? s.agent.status : null;
    if (asking) {
      // The agent's question is drawn, not said, so say() never kept it: the phone gets the exact thing it asks to
      // confirm (live run 2026-11-30: it got an earlier step's "Done" and the command timed out unseen). A question is
      // not a failure, so it does not count as warned.
      const text = this.scrubReply(asking.text);
      if (replies.at(-1) !== text) replies.push(text);
    }
    if (!acted && replies.length === 0) replies.push(INJECT_NOT_TAKEN);
    if (!finished) replies.push(INJECT_STILL_WORKING);
    // It broke off under the command (not by the command's own words): that is a failure, and the phone hears why.
    // A lock this command asked for is what was wanted, not a break.
    const lockedAsAsked = this.session !== s && s.ended === "locked" && s.helper.powerAsked > powerBefore;
    if (lockedAsAsked) replies.push(LOCKED_AS_ASKED);
    const broke = this.session !== s && !lockedAsAsked ? BROKE_OFF[s.ended ?? ""] : undefined;
    if (broke !== undefined) replies.push(broke);
    if (capture.stopped && !replies.includes(REFUSALS.cancelled)) replies.push(REFUSALS.cancelled);
    const ok = acted && !capture.warned && !capture.stopped && broke === undefined;
    this.deps.log.info("control_inject", { acted, finished, replies: replies.length, ok });
    return { heard, replies, ok };
  }

  /** Nothing more will happen for this command without the user: it is over, or it waits for "confirm" or a number. */
  private commandDone(s: Session): boolean {
    if (this.session !== s) return true;
    if (s.executor.awaitingConfirm || s.executor.awaitingNumber || s.agent?.awaitingConfirm) return true;
    return !s.executor.busy && !s.planning && !(s.agent?.busy ?? false);
  }

  /** Resolves true once `done()` holds (checked now, then every INJECT_POLL_MS), false after `ms`. */
  private waitUntil(done: () => boolean, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (done()) return resolve(true);
      let stopPoll: () => void = () => {};
      let stopLimit: () => void = () => {};
      const end = (result: boolean): void => {
        stopPoll();
        stopLimit();
        resolve(result);
      };
      stopPoll = this.deps.every(INJECT_POLL_MS, () => done() && end(true));
      stopLimit = this.deps.after(ms, () => end(false));
    });
  }

  /** A display was added, removed or changed: the screen numbers the user was told are no longer the real ones. */
  displaysChanged(): void {
    const s = this.session;
    if (!s) return;
    const now = this.deps.screens();
    if (now.length === s.screens.length && sameRects(s.screens.map((sc) => sc.bounds), now.map((sc) => sc.bounds))) return;
    this.turnOff("displays");
  }

  // ---------- on and off ----------

  private whenCurrent(s: Session, fn: () => void): void {
    if (this.session === s) fn();
  }

  private scrubReply(text: string): string {
    return scrubReply(text, this.deps.profileDir);
  }

  private scrub(err: unknown): string {
    return scrubError(String(err), "", this.deps.profileDir);
  }

  private turnOn(mic = true): void {
    const screens = this.deps.screens();
    if (screens.length === 0) {
      this.deps.log.error("control_start_failed", { reason: "no_screens" });
      this.deps.notify(OVERLAY_FAILED);
      return;
    }
    const s: Session = {
      screens,
      overlays: new Map(),
      helper: new ControlHelper(
        () => this.deps.spawnHelper(),
        this.deps.log,
        { onExit: () => this.whenCurrent(s, () => this.fail(s, "helper_exit", HELPER_FAILED)) },
        { after: (ms, fn) => this.deps.after(ms, fn) },
      ),
      helperReady: false,
      executor: undefined as unknown as Executor,
      listener: null,
      listening: false,
      micOn: mic,
      brainReady: false,
      brainProblem: null,
      brainLookedFor: 0,
      brainChecked: false,
      brainTouched: false,
      stopTick: () => {},
      stopTimers: new Set(),
      message: null,
      speaking: false,
      cue: null,
      badges: [],
      banners: new Set(),
      seq: 0,
      planning: false,
      planSeq: 0,
      lastCommandAt: this.deps.now(),
      drawn: new Map(),
      agent: null,
      lastAnswer: null,
      ask: null,
    };
    s.executor = new Executor({
      helper: s.helper,
      screens: () => s.screens,
      open: (what, pick) => this.deps.open(what, pick),
      openFile: (path, folder) => this.deps.openFile(path, folder),
      ground: (target, elements) => this.ground(s, target, elements),
      ui: this.uiFor(s),
      pointerCommand: this.deps.pointerCommand ? (command, heardAt) => this.deps.pointerCommand!(command, heardAt) : undefined,
      showHelp: () => this.deps.showHelp(),
      after: (ms, fn) => this.deps.after(ms, fn),
      now: () => this.deps.now(),
      log: this.deps.log,
    });
    s.agent = this.makeAgent(s);
    this.session = s;
    s.stopTick = this.deps.every(TICK_MS, () => this.whenCurrent(s, () => this.onTick(s)));
    this.deps.log.info("control_on", { head: this.deps.head, screens: screens.length, ai: this.deps.brain !== null });

    try {
      this.openOverlays(s);
    } catch (err) {
      this.deps.log.error("control_start_failed", { part: "overlay", error: this.scrub(err) });
      this.fail(s, "overlay_failed", OVERLAY_FAILED);
      return;
    }
    this.startHelper(s);
    this.startBrain(s);
    this.startSpeech(s);
    this.deps.onChange(true);
    this.redraw(s);
  }

  /** Ends the session for `reason` (a fixed code, logged). Safe when already off. */
  private turnOff(reason: string): void {
    const s = this.session;
    if (!s) return;
    s.ended = reason;
    s.executor.cancel("off");
    s.agent?.stop("off");
    this.session = null;
    s.stopTick();
    for (const stop of s.stopTimers) stop();
    s.stopTimers.clear();
    s.listener?.stop();
    s.helper.stop();
    // Closing the windows releases the microphone.
    for (const overlay of s.overlays.values()) overlay.port.close();
    if (s.brainTouched && this.deps.brain) {
      this.deps.brain.unload().catch(() => this.deps.log.warn("control_brain_unload_failed", {}));
    }
    this.deps.log.info("control_off", { reason });
    this.deps.onChange(false);
  }

  /** Turns off because something broke, and says so where it outlives the overlays. */
  private fail(s: Session, reason: string, message: string): void {
    if (this.session !== s) return;
    this.turnOff(reason);
    this.deps.notify(message);
  }

  /** The agent's driver for session `s`, when the setting is on. Its pill goes through the session's own pill. */
  private makeAgent(s: Session): AgentDriver | null {
    const agent = this.deps.agent;
    if (!agent) return null;
    return new AgentDriver({
      brain: agent.brain,
      // The session's own executor: the agent's steps and the spoken ones share its confirm and its stop.
      slots: agent.slots(s.helper, s.executor),
      readAsks: (path) => agent.readAsks(path),
      helper: s.helper,
      screens: () => s.screens,
      askedMs: () => s.executor.askedMs,
      every: (ms, fn) => this.deps.every(ms, fn),
      after: (ms, fn) => this.deps.after(ms, fn),
      now: () => this.deps.now(),
      log: this.deps.log,
      changed: () =>
        this.whenCurrent(s, () => {
          // The newest stage replaces what was said or the last note.
          s.message = null;
          this.redraw(s);
        }),
      finished: (pill) =>
        this.whenCurrent(s, () => {
          this.touch(s);
          s.lastAnswer = { text: pill.text, tone: pill.tone, long: pill.long, ms: pill.ms };
          this.say(s, pill.text, pill.tone, false, { long: pill.long, ms: pill.ms });
        }),
    });
  }

  // ---------- parts ----------

  private openOverlays(s: Session): void {
    // Screen 1 first: its page has the microphone and sets the shared session's rules.
    for (const screen of [...s.screens].sort((a, b) => a.number - b.number)) {
      const role: VoiceOverlayRole = screen.number === 1 ? "audio" : "draw";
      const port = this.deps.createOverlay(screen, role, () => this.whenCurrent(s, () => this.fail(s, "overlay_failed", OVERLAY_FAILED)));
      const overlay: Overlay = { port, screen, ready: false };
      s.overlays.set(screen.number, overlay);
      port.on("control:ready", () => this.whenCurrent(s, () => this.onPageReady(s, overlay, role)));
      // A draw page only draws: nothing else it might send is listened to.
      if (role === "draw") continue;
      port.on("control:error", (raw) =>
        this.whenCurrent(s, () => {
          const e = parseControlError(raw);
          if (!e) return this.deps.log.warn("control_message_invalid", { channel: "control:error" });
          this.deps.log.error("control_page_error", { stage: e.stage, error: this.scrub(e.error) });
          this.fail(s, "mic_failed", MIC_FAILED);
        }),
      );
      port.on("control:audio", (raw) =>
        this.whenCurrent(s, () => {
          const samples = parseControlAudio(raw);
          if (!samples) return this.deps.log.warn("control_message_invalid", { channel: "control:audio" });
          s.listener?.feed(samples);
        }),
      );
    }
  }

  private onPageReady(s: Session, overlay: Overlay, role: VoiceOverlayRole): void {
    overlay.ready = true;
    s.drawn.delete(overlay.screen.number);
    this.deps.log.info("control_page_ready", { role });
    overlay.port.send("control:init", { mic: role === "audio" && s.listening && s.micOn });
    this.showBanner(s, overlay.screen.number);
    this.redraw(s);
  }

  /** The screen's number, large in the middle, for BANNER_MS. */
  private showBanner(s: Session, screenNumber: number): void {
    s.banners.add(screenNumber);
    this.later(s, BANNER_MS, () => {
      s.banners.delete(screenNumber);
      this.redraw(s);
    });
  }

  /** A timer that is cancelled with the session. */
  private later(s: Session, ms: number, fn: () => void): void {
    let stop: () => void = () => {};
    stop = this.deps.after(ms, () => {
      s.stopTimers.delete(stop);
      this.whenCurrent(s, fn);
    });
    s.stopTimers.add(stop);
  }

  private startHelper(s: Session): void {
    const began = this.deps.now();
    s.helper.start().then(
      () =>
        this.whenCurrent(s, () => {
          s.helperReady = true;
          this.deps.log.info("control_helper_ready", { ms: this.deps.now() - began });
        }),
      (err: unknown) =>
        this.whenCurrent(s, () => {
          this.deps.log.error("control_helper_failed", { stage: "start", error: this.scrub(err) });
          this.fail(s, "helper_failed", HELPER_FAILED);
        }),
    );
  }

  /** Looks the local AI up and loads it, in the background: grammar commands never wait for it. */
  private startBrain(s: Session): void {
    const brain = this.deps.brain;
    if (!brain) return;
    // This first look is the one for the phrase that turned voice control on.
    s.brainLookedFor = s.seq + 1;
    void this.lookAtBrain(s, brain);
  }

  private lookAtBrain(s: Session, brain: VoiceBrain): Promise<void> {
    return brain.status().then(
      (status) => {
        this.whenCurrent(s, () => {
          s.brainChecked = true;
          s.brainReady = status.ok;
          s.brainProblem = status.ok ? null : (NO_AI_TEXT[status.reason] ?? null);
          this.deps.log.info("control_brain", status.ok ? { ok: true } : { ok: false, reason: status.reason });
          if (!status.ok) return;
          s.brainTouched = true;
          brain.warm().catch(() => this.deps.log.warn("control_brain_warm_failed", {}));
        });
      },
      () => this.whenCurrent(s, () => {
        s.brainChecked = true;
        this.deps.log.warn("control_brain", { ok: false, reason: "unreachable" });
      }),
    );
  }

  /** The microphone opens once the speech model is in; a missing one is downloaded first. */
  private startSpeech(s: Session): void {
    if (this.deps.speechModel.ready()) {
      this.beginListening(s);
      return;
    }
    this.say(s, DOWNLOADING_PILL, "info", true);
    const began = this.deps.now();
    this.deps.log.info("control_speech_download_started", {});
    this.deps.speechModel.download().then(
      () =>
        this.whenCurrent(s, () => {
          this.deps.log.info("control_speech_download_finished", { ms: this.deps.now() - began });
          s.message = null;
          this.beginListening(s);
        }),
      (err: unknown) =>
        this.whenCurrent(s, () => {
          this.deps.log.error("control_speech_download_failed", { error: this.scrub(err) });
          this.fail(s, "speech_download_failed", SPEECH_FAILED);
        }),
    );
  }

  private beginListening(s: Session): void {
    s.listening = true;
    s.lastCommandAt = this.deps.now();
    // Loading takes about a second, and longer on a busy PC: do it now, not when the first phrase ends.
    this.deps.speechModel.warm?.();
    s.listener = new UtteranceListener({
      transcribe: (samples) => this.deps.transcribe(samples),
      now: () => this.deps.now(),
      onUtterance: (u) => this.whenCurrent(s, () => this.onUtterance(s, u)),
      onSpeaking: (speaking) =>
        this.whenCurrent(s, () => {
          s.speaking = speaking;
          this.redraw(s);
        }),
      log: this.deps.log,
    });
    // A page that is already up opens its microphone now; one still loading is told when it is ready.
    if (s.micOn) this.openMic(s);
    this.redraw(s);
  }

  private openMic(s: Session): void {
    for (const overlay of s.overlays.values()) {
      if (overlay.ready && overlay.screen.number === 1) overlay.port.send("control:init", { mic: true });
    }
  }

  /** The voice shortcut while a phone command had voice control on: the PC microphone joins in. */
  private micOn(s: Session): void {
    s.micOn = true;
    this.deps.log.info("control_mic_on", {});
    if (s.listening) this.openMic(s);
    this.redraw(s);
  }

  // ---------- what was said ----------

  private grammarContext(s: Session): GrammarContext {
    return {
      screens: s.screens.length,
      head: this.deps.head,
      // A number is also an answer while an unsure "open" lists its choices.
      numbersShown: s.executor.numbersShown || s.executor.awaitingNumber,
      awaitingConfirm: s.executor.awaitingConfirm || (s.agent?.awaitingConfirm ?? false),
      layout: s.screens,
    };
  }

  /** The text after the wake word, or null when it does not start with it. */
  private afterWakeWord(text: string): string | null {
    const wake = this.deps.wakeWord === null ? "" : normalise(this.deps.wakeWord);
    if (wake === "") return text;
    const count = wake.split(" ").length;
    const words = text.split(/\s+/).filter((w) => w !== "");
    if (normalise(words.slice(0, count).join(" ")) !== wake) return null;
    return words.slice(count).join(" ");
  }

  private onUtterance(s: Session, utterance: Utterance): void {
    if (this.deps.barVisible()) {
      this.deps.log.info("control_ignored", { reason: "bar" });
      return;
    }
    const woken = this.afterWakeWord(utterance.text);
    const text = woken ?? utterance.text;
    if (woken !== null && text.trim() === "") return; // only the wake word was said
    const ctx = this.grammarContext(s);
    const parsed = parseCommand(text, ctx);
    if (woken === null) {
      // No wake word: only an answer to something already going on is taken ("stop", "confirm", a badge number).
      const answer = parsed !== null && (parsed.kind === "meta" || (parsed.steps.length === 1 && parsed.steps[0]!.op === "clickNumber"));
      if (!answer || !(s.executor.busy || s.planning || s.agent?.busy)) {
        this.deps.log.info("control_ignored", { reason: "wake" });
        return;
      }
    }
    const waiting = s.executor.awaitingNumber ? "number" : s.executor.awaitingConfirm ? "confirm" : null;
    if (waiting !== null && !answersWait(parsed, waiting)) {
      // A question is waiting (a numbered choice, or "confirm"): another phrase neither starts the planner nor hides
      // the question, which then waited 10 s unseen (the lee-chrome bug, 2026-11-25). "Stop" still cancels.
      this.deps.log.info("control_ignored", { reason: "awaiting_answer" });
      const reminder = waiting === "number" ? SAY_A_NUMBER : SAY_CONFIRM;
      this.say(s, s.ask ? `${reminder} · ${s.ask.text}` : reminder, s.ask?.tone ?? "info", false, undefined, true);
      return;
    }
    if (s.agent?.busy && parsed?.kind !== "meta") {
      // One request at a time: a second one is not queued (the PC will have changed by then) and does not cut the
      // first off halfway; "stop" is the way to drop it.
      this.deps.log.info("control_ignored", { reason: "agent_busy" });
      this.say(s, AGENT_BUSY, "info");
      return;
    }
    // Only a phrase that is acted on supersedes a plan the AI is still working on: background speech does not.
    const seq = ++s.seq;
    this.say(s, `“${clip(text, HEARD_CHARS)}”`, "info");
    if (s.helperReady && needsCurrentScreen(text, ctx)) {
      // "The other screen": which one depends on where the user is, so ask the helper, then parse again. Asked even
      // when the grammar read something: without the screen, "open spotify on the other screen" reads as an app name.
      // Counted as planning, so a bare "stop" (no wake word) is taken as an answer while the helper is asked.
      s.planning = true;
      s.planSeq = seq;
      this.currentScreen(s).then((currentScreen) =>
        this.whenCurrent(s, () => {
          if (this.endPlanning(s, seq)) return; // a newer phrase, or "stop", came while the helper was asked
          this.act(s, parseCommand(text, { ...this.grammarContext(s), currentScreen }), text, seq, utterance.startedAt);
        }),
      );
      return;
    }
    this.act(s, parsed, text, seq, utterance.startedAt);
  }

  /** A phrase that is acted on: a meta command, grammar steps, or the AI for anything the grammar did not read. */
  private act(s: Session, parsed: Parsed | null, text: string, seq: number, heardAt: number): void {
    if (parsed?.kind === "meta") {
      this.onMeta(s, parsed.meta, text);
      return;
    }
    const repeat = parsed === null && isRepeatRequest(text);
    if (s.agent && !repeat && !this.answersNumbers(s, parsed) && this.deps.agentFirst?.()) {
      this.startAgent(s, s.agent, text, true);
      return;
    }
    if (s.agent && !repeat && parsed === null && s.agent.asking !== null) {
      // The agent asked something (issue #27): a phrase the grammar can't read goes to it with that question, and the
      // model tells an answer ("the second one") from a new request. The planner would read "the second one" on its own.
      this.startAgent(s, s.agent, text);
      return;
    }
    // A command the grammar reads ("type hello", "open spotify") runs as always, and the owner has moved on: the
    // question is dropped, so a later phrase is not taken as its answer (review round 1).
    if (parsed !== null) s.agent?.forget();
    if (parsed?.kind === "steps") {
      if (parsed.steps.some((step) => step.op === "type" && typedPlaceholder(step.text))) {
        // "type my name": the words stand for text the user did not say, and only said words are ever typed.
        this.deps.log.info("control_refused", { reason: "placeholder" });
        this.say(s, PLACEHOLDER_PILL, "warn");
        return;
      }
      const into = typeIntoWindow(text);
      if (into && s.helperReady) {
        this.typeInto(s, parsed.steps, into, text, seq, heardAt);
        return;
      }
      this.runGrammar(s, parsed.steps, heardAt);
      return;
    }
    if (repeat) {
      // "say that again": the last answer comes back for its reading time; the AI is not asked.
      this.touch(s);
      this.deps.log.info("control_understood", { via: "grammar", meta: "repeat" });
      const last = s.lastAnswer;
      if (last) this.say(s, last.text, last.tone, false, { long: last.long, ms: last.ms });
      else this.say(s, NOTHING_TO_REPEAT, "info");
      return;
    }
    this.askBrain(s, text, seq, heardAt);
  }

  /** A bare number while numbers are on screen (badges, or an unsure open's choices): the executor's to answer. */
  private answersNumbers(s: Session, parsed: Parsed | null): boolean {
    const only = parsed?.kind === "steps" && parsed.steps.length === 1 ? parsed.steps[0]! : null;
    return only?.op === "clickNumber" && (s.executor.awaitingNumber || s.executor.numbersShown);
  }

  private runGrammar(s: Session, steps: Step[], heardAt: number): void {
    this.touch(s);
    this.deps.log.info("control_understood", { via: "grammar", steps: steps.length });
    this.execute(s, steps, "grammar", heardAt);
  }

  /**
   * "type hello in notepad": typed there when a window of that name is open (focus, then type). Otherwise the phrase
   * names no window ("type see you in the morning"): the AI reads it when it is on ("open notepad, type hello"), and
   * without it the words are typed whole, as before. Counted as planning while the windows are read, like the screen.
   */
  private typeInto(s: Session, literal: Step[], into: { window: string; steps: Step[] }, text: string, seq: number, heardAt: number): void {
    s.planning = true;
    s.planSeq = seq;
    s.helper.windows().then(
      (wins) =>
        this.whenCurrent(s, () => {
          if (this.endPlanning(s, seq)) return;
          if (runningWindow(wins, into.window)) this.runGrammar(s, into.steps, heardAt);
          else if (this.deps.brain && s.brainReady) this.askBrain(s, text, seq, heardAt);
          else this.runGrammar(s, literal, heardAt);
        }),
      () =>
        this.whenCurrent(s, () => {
          if (this.endPlanning(s, seq)) return;
          this.deps.log.warn("control_windows_failed", {});
          this.say(s, REFUSALS.helper, "warn");
        }),
    );
  }

  /**
   * The screen the user is on: the one holding the centre of the front window, or the pointer when no window is in
   * front. Undefined when the helper cannot tell. Nothing it reads is logged: window titles are private.
   */
  private async currentScreen(s: Session): Promise<number | undefined> {
    try {
      const front = (await s.helper.windows()).find((w) => w.foreground && !w.minimized);
      if (this.session !== s) return undefined;
      const at = front ? centreOf(front.rect) : await s.helper.pointer();
      return s.screens.find((screen) => contains(screen.bounds, at))?.number;
    } catch {
      if (this.session === s) this.deps.log.warn("control_current_screen_failed", {});
      return undefined;
    }
  }

  private declinesStep(s: Session, text: string): boolean {
    return s.agent?.awaitingConfirm === true && AGENT_DECLINE.has(normalise(text));
  }

  private onMeta(s: Session, meta: Meta, text: string): void {
    this.touch(s);
    this.deps.log.info("control_understood", { via: "grammar", meta });
    switch (meta) {
      case "off":
        this.turnOff("voice");
        return;
      case "cancel": {
        if (this.declinesStep(s, text)) {
          s.agent?.decline();
          return;
        }
        s.seq++;
        s.planning = false;
        // "Never mind" also drops a question the agent asked: the next phrase is a new request.
        s.agent?.forget();
        const wasBusy = s.executor.busy || (s.agent?.busy ?? false);
        // The agent says "Stopped" (and what ran before) itself.
        s.agent?.stop("voice");
        s.executor.cancel("voice");
        this.deps.cancelPointerCue?.();
        // A run that was stopped reports "Stopped" itself; with nothing running, say it here.
        if (!wasBusy) this.say(s, REFUSALS.cancelled, "info");
        return;
      }
      case "confirm":
        if (s.agent?.confirm()) return;
        if (!s.executor.confirm()) this.say(s, NOTHING_TO_CONFIRM, "info");
        return;
    }
  }

  /** Not a grammar command: the local AI may turn it into steps. */
  private askBrain(s: Session, text: string, seq: number, heardAt: number): void {
    const brain = this.deps.brain;
    // Not ready at the last look: one more look for this phrase, so starting Ollama is enough.
    if (brain && !s.brainReady && s.brainChecked && seq > s.brainLookedFor) {
      s.brainLookedFor = seq;
      s.planning = true;
      s.planSeq = seq;
      this.say(s, WORKING_PILL, "doing", true);
      void this.lookAtBrain(s, brain).then(() =>
        this.whenCurrent(s, () => {
          if (this.endPlanning(s, seq)) return;
          this.askBrain(s, text, seq, heardAt);
        }),
      );
      return;
    }
    if (!brain || !s.brainReady) {
      this.deps.log.info("control_understood", { via: "none", ai: false });
      // A new install: "I didn't understand that" alone would not say that nothing is set up to understand it.
      this.say(s, s.brainProblem ?? REFUSALS.not_understood, "warn", false, s.brainProblem ? { long: true, ms: readingMs(s.brainProblem) } : undefined);
      return;
    }
    if (s.agent && (isFileRequest(text) || namedCloseTarget(text) !== null)) {
      // Files are the agent's: its tools act on them directly and confirm what is permanent. The planner can only
      // click through Explorer (the real-app run's delete became a click plan that timed out). So is a close that
      // names a window: close_window confirms the exact window it picked (follow-up 6.2).
      this.startAgent(s, s.agent, text);
      return;
    }
    s.planning = true;
    s.planSeq = seq;
    this.say(s, WORKING_PILL, "doing", true);
    const began = this.deps.now();
    planWithBrain(text, { screens: s.screens.length, head: this.deps.head, layout: s.screens }, brain).then(
      (steps) =>
        this.whenCurrent(s, () => {
          if (this.endPlanning(s, seq)) return;
          this.deps.log.info("control_understood", { via: "ai", steps: steps?.length ?? 0, ms: this.deps.now() - began });
          if (!steps || steps.length === 0) {
            if (s.agent) this.startAgent(s, s.agent, text);
            else this.say(s, REFUSALS.not_understood, "warn");
            return;
          }
          this.touch(s);
          this.execute(s, steps, "ai", heardAt);
        }),
      () =>
        this.whenCurrent(s, () => {
          if (this.endPlanning(s, seq)) return;
          this.say(s, REFUSALS.not_understood, "warn");
        }),
    );
  }

  /**
   * The agent takes the phrase: the planner found no steps, it is about files, or Claude goes first (`first`). It needs
   * the helper (the PC's windows) like a run does.
   */
  private startAgent(s: Session, agent: AgentDriver, text: string, first = false): void {
    if (!s.helperReady) {
      this.say(s, STARTING_PILL, "info");
      return;
    }
    this.touch(s);
    this.deps.log.info("control_understood", first ? { via: "agent", first } : { via: "agent" });
    agent.start(text);
  }

  /**
   * The AI's answer (or failure) for request `seq` is in. Clears `planning` when this was the newest request, even if a
   * later phrase made the plan stale, so the idle timeout and the wake-word gate never wait on a plan nobody will use.
   * True when the plan is stale and must be dropped.
   */
  private endPlanning(s: Session, seq: number): boolean {
    if (s.planSeq === seq) {
      s.planning = false;
      if (s.message?.text === WORKING_PILL) {
        s.message = null;
        this.redraw(s);
      }
    }
    // A newer utterance, or "stop", came while the AI was thinking: this plan is stale.
    return s.seq !== seq;
  }

  private execute(s: Session, steps: Step[], source: "grammar" | "ai", heardAt: number): void {
    // Everything but the head pointer's own commands needs the helper; "Starting up" beats a confusing failure.
    if (!s.helperReady) {
      this.say(s, STARTING_PILL, "info");
      return;
    }
    s.executor.run(steps, { source, heardAt }).catch((err: unknown) => {
      // run() reports its own failures as outcomes; this only catches a bug.
      this.deps.log.error("control_run_threw", { error: this.scrub(err) });
    });
  }

  /** Name matching first, then the AI as an index picker; the executor decides what to do with the result. */
  private async ground(s: Session, target: string, elements: UiElement[]): Promise<GroundResult> {
    const byName = matchByName(target, elements);
    const brain = this.deps.brain;
    if (byName.kind !== "none" || !brain || !s.brainReady) return byName;
    try {
      return await groundWithBrain(target, elements, brain);
    } catch {
      return { kind: "none" };
    }
  }

  /** An understood command: the idle clock starts again. */
  private touch(s: Session): void {
    s.lastCommandAt = this.deps.now();
  }

  // ---------- the screen ----------

  private uiFor(s: Session): ControlUi {
    return {
      say: (text, tone, whole) => {
        s.ask = { text, tone };
        this.say(s, text, tone, false, undefined, whole);
      },
      cue: (rect, ms) =>
        this.whenCurrent(s, () => {
          s.cue = { rect, ms, id: ++this.cueIds };
          this.redraw(s);
        }),
      hideCue: () =>
        this.whenCurrent(s, () => {
          if (s.cue === null) return;
          s.cue = null;
          this.redraw(s);
        }),
      badges: (items) =>
        this.whenCurrent(s, () => {
          s.badges = items ?? [];
          this.redraw(s);
        }),
    };
  }

  /**
   * `sticky`: stays until something replaces it (a download, the AI thinking), not for MESSAGE_MS only. `shown`: the
   * agent's result, which may wrap up to MAX_LONG_PILL_CHARS and stays `ms` (timed to be read).
   */
  private say(s: Session, text: string, tone: PillTone, sticky = false, shown?: { long: boolean; ms: number }, whole = false): void {
    if (this.session !== s) return;
    const long = shown?.long === true;
    const shownText = clip(text, long ? MAX_LONG_PILL_CHARS : MAX_PILL_CHARS);
    this.collect(whole ? text : shownText, tone);
    s.message = {
      text: shownText,
      tone,
      until: sticky ? Number.POSITIVE_INFINITY : this.deps.now() + (shown?.ms ?? MESSAGE_MS),
      ...(long ? { long: true } : {}),
    };
    this.redraw(s);
  }

  /** While inject() runs, what the user is shown for the command is kept (not the echo of what was heard, nor "working"). */
  private collect(text: string, tone: PillTone): void {
    const c = this.capture;
    if (!c || text === c.echo || text === WORKING_PILL) return;
    const scrubbed = this.scrubReply(text);
    if (c.replies.at(-1) !== scrubbed) c.replies.push(scrubbed);
    if (tone === "warn") c.warned = true;
  }

  private onTick(s: Session): void {
    if (s.message && this.deps.now() >= s.message.until && !s.executor.busy) s.message = null;
    // Idle counts from the last understood command, and not while something is running or the AI is working.
    if (s.listening && !s.executor.busy && !s.planning && !s.agent?.busy && this.deps.now() - s.lastCommandAt >= this.deps.idleMs) {
      this.turnOff("idle");
      return;
    }
    this.redraw(s);
  }

  private pill(s: Session): PillDraw {
    const agent = s.agent?.status ?? null;
    // The exact thing waiting for "confirm" is never hidden behind a note.
    if (agent && s.agent?.awaitingConfirm) return pillOf(agent);
    if (s.message) return { text: s.message.text, tone: s.message.tone, ...(s.message.long ? { long: true } : {}) };
    if (agent) return pillOf(agent);
    // The agent's question stays until it is answered or its time is up (issue #27).
    const asking = s.agent?.askingText ?? null;
    if (asking !== null) return pillOf({ text: asking, tone: "info", long: true });
    return { text: !s.listening ? DOWNLOADING_PILL : s.micOn ? LISTENING_PILL : PHONE_ONLY_PILL, tone: "idle" };
  }

  /** Where `r` goes in a screen's page: DIP px from the screen's own corner. */
  private toPage(overlay: Overlay, r: Rect): Rect {
    const scale = overlay.port.scale && overlay.port.scale > 0 ? overlay.port.scale : 1;
    const { x, y } = overlay.screen.bounds;
    return { x: (r.x - x) / scale, y: (r.y - y) / scale, w: r.w / scale, h: r.h / scale };
  }

  /** Sends each ready screen its picture when it changed: the pill (main screen), the cue, the badges, the banner. */
  private redraw(s: Session): void {
    if (this.session !== s) return;
    const pill = this.pill(s);
    for (const overlay of s.overlays.values()) {
      if (!overlay.ready) continue;
      const n = overlay.screen.number;
      const here = (r: Rect): boolean => contains(overlay.screen.bounds, centreOf(r));
      const payload: ControlDrawPayload = {
        pill: n === 1 ? pill : null,
        speaking: n === 1 && s.speaking,
        cue: s.cue && here(s.cue.rect) ? { rect: this.toPage(overlay, s.cue.rect), ms: s.cue.ms, id: s.cue.id } : null,
        badges: s.badges.filter((b) => here(b.rect)).map((b) => ({ n: b.n, rect: this.toPage(overlay, b.rect) })),
        banner: s.banners.has(n) ? clip(String(n), MAX_BANNER_CHARS) : null,
      };
      const key = JSON.stringify(payload);
      if (s.drawn.get(n) === key) continue;
      s.drawn.set(n, key);
      overlay.port.send("control:draw", payload);
    }
  }
}

type PillDraw = NonNullable<ControlDrawPayload["pill"]>;

/** An agent stage or confirm as a pill. `long` is left out unless set, so a short pill is drawn exactly as before. */
function pillOf(status: { text: string; tone: PillTone; long: boolean }): PillDraw {
  return { text: clip(status.text, status.long ? MAX_LONG_PILL_CHARS : MAX_PILL_CHARS), tone: status.tone, ...(status.long ? { long: true } : {}) };
}

function centreOf(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

