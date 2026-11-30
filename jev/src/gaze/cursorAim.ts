// Aim test v2 in main: opens a button window per display, runs nine targets through cursor mode's own click (Space →
// the cue → the helper's real click), scores the click the window reports, and saves the numbers. Everything with a
// side effect is injected; the controller owns this object for one gaze session.
import {
  AIM2_PAUSE_MS,
  AIM2_TARGETS,
  AIM2_TIMEOUT_MS,
  aim2FileName,
  aimButtons,
  Aim2Run,
  parseAimClicked,
  parseAimKey,
  pickAim2Targets,
  summariseAim2,
  type Aim2Summary,
  type Aim2TargetResult,
  type AimButton,
  type AimKey,
  type AimMainToPage,
  type AimPageToMain,
} from "../core/gaze/aim2";
import { primaryOf, type Layout, type LayoutDisplay, type Rect } from "../core/screen/displays";
import { scrubError } from "../core/screen/scrub";
import type { Logger } from "../core/log";
import type { OverlayPort } from "./controller";

/** A window click counts only this soon after the helper sent one; any other was a hand on the mouse. */
const CLICK_WINDOW_MS = 1000;
const START_HINT = "Aim test: click this window, then press Space to start";
const WINDOW_FAILED = "The aim test window closed.";
const targetHint = (n: number): string => `Target ${n} of ${AIM2_TARGETS}: point at the orange button, then press Space`;

export type AimWindowPort = OverlayPort<AimMainToPage, AimPageToMain>;

/** One run as saved in the logs folder: numbers only. */
export interface Aim2Record {
  when: string;
  type: "aim2";
  /** 1 for this process's first run, and so on. */
  run: number;
  snap: true;
  displays: { id: number; phys: Rect; scale: number }[];
  summary: Aim2Summary;
  results: Aim2TargetResult[];
  /** Clicks on a button the helper didn't send (a hand on the mouse): ignored, and counted here. */
  strayClicks: number;
}

export interface CursorAimDeps {
  log: Logger;
  now(): number;
  after(ms: number, fn: () => void): () => void;
  /** The user's profile folder: never shown or logged in an error. */
  profileDir: string;
  createAimWindow(display: LayoutDisplay, onFailed: (error: string) => void): AimWindowPort;
  /** Writes one run to the logs folder. May throw. */
  saveResult(fileName: string, record: Aim2Record): void;
  /** Space during a target: click where the pointer is (the same path as "click it"). */
  click(): void;
  /** Esc: gaze off. */
  end(): void;
  /** C: calibrate again. */
  recalibrate(): void;
  /** A window closed or crashed: gaze off with this message. */
  failed(error: string): void;
}

/** waiting: for the Space that starts a run; running: a target is up; pause: between targets; done: the summary is up. */
type Phase = "waiting" | "running" | "pause" | "done";

function summaryHint(s: Aim2Summary, status: string): string {
  const sizes = Object.entries(s.bySize)
    .map(([size, hits]) => `${size} px ${hits}`)
    .join(" · ");
  return `Aim test: hits ${s.hits} · median ${s.medianHitMs ?? "–"} ms · wrong ${s.wrong} · timed out ${s.timedOut} · ${sizes} · ${status}. R run again · C recalibrate · Esc end`;
}

export class CursorAim {
  private readonly windows = new Map<number, AimWindowPort>();
  private readonly ready = new Set<number>();
  private readonly buttons: AimButton[];
  private run: Aim2Run | null = null;
  private runs = 0;
  private phase: Phase = "waiting";
  private cancelTimer: (() => void) | null = null;
  /** The primary window's hint while no target is up. */
  private hint = START_HINT;
  /** Until when a window click is believed (the helper sent one just before). */
  private clickUntil = Number.NEGATIVE_INFINITY;
  private strayClicks = 0;

  constructor(
    private readonly deps: CursorAimDeps,
    private readonly layout: Layout,
  ) {
    this.buttons = aimButtons(layout.map((d) => ({ id: d.id, w: d.dip.width, h: d.dip.height })));
  }

  /** Gaze is live: the windows open (once per session) and wait for a Space. */
  start(): void {
    if (this.windows.size > 0) return;
    for (const d of this.layout) {
      const window = this.deps.createAimWindow(d, () => this.deps.failed(WINDOW_FAILED));
      this.windows.set(d.id, window);
      const ids = new Set(this.buttons.filter((b) => b.display === d.id).map((b) => b.id));
      window.on("aim:ready", () => {
        this.ready.add(d.id);
        this.draw();
      });
      window.on("aim:key", (raw) => {
        const key = parseAimKey(raw);
        if (key) this.onKey(key);
        else this.deps.log.warn("gaze_message_invalid", { channel: "aim:key" });
      });
      window.on("aim:clicked", (raw) => {
        const id = parseAimClicked(raw, ids);
        if (id !== null) this.onClicked(id);
        else this.deps.log.warn("gaze_message_invalid", { channel: "aim:clicked" });
      });
    }
  }

  /** The controller just sent the helper a click: a window click in the next moment is that click. */
  acted(): void {
    this.clickUntil = this.deps.now() + CLICK_WINDOW_MS;
  }

  /** A cue was cancelled (the head moved off): counted on the current target, which stays up. */
  cancelled(): void {
    if (this.phase === "running") this.run?.cancelled();
  }

  close(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    for (const window of this.windows.values()) window.close();
    this.windows.clear();
  }

  private onKey(key: AimKey): void {
    if (key === "escape") return this.deps.end();
    if (key === "space") {
      // The first Space proves the keyboard reaches the test; only then is anything timed.
      if (this.phase === "waiting") return this.startRun();
      if (this.phase === "running") return this.deps.click();
      return;
    }
    if (this.phase !== "done") return;
    if (key === "r") this.startRun();
    else this.deps.recalibrate();
  }

  private startRun(): void {
    this.run = new Aim2Run(this.buttons, pickAim2Targets(this.buttons, ++this.runs));
    this.strayClicks = 0;
    this.showTarget();
  }

  private showTarget(): void {
    const run = this.run!;
    if (run.done) return this.finish();
    this.phase = "running";
    run.show(this.deps.now());
    this.cancelTimer = this.deps.after(AIM2_TIMEOUT_MS, () => {
      run.timedOut();
      this.next();
    });
    this.draw();
  }

  private onClicked(id: number): void {
    if (this.phase !== "running" || this.deps.now() > this.clickUntil) {
      this.strayClicks++;
      return;
    }
    this.clickUntil = Number.NEGATIVE_INFINITY;
    this.cancelTimer?.();
    this.run!.clicked(id, this.deps.now());
    this.next();
  }

  private next(): void {
    this.phase = "pause";
    this.draw();
    this.cancelTimer = this.deps.after(AIM2_PAUSE_MS, () => this.showTarget());
  }

  private finish(): void {
    const run = this.run!;
    this.phase = "done";
    this.cancelTimer = null;
    const when = new Date(this.deps.now());
    const summary = summariseAim2(run.results);
    this.deps.log.info("gaze_aim_result", { run: this.runs, ...summary, strayClicks: this.strayClicks });
    const record: Aim2Record = {
      when: when.toISOString(),
      type: "aim2",
      run: this.runs,
      snap: true,
      displays: this.layout.map((d) => ({ id: d.id, phys: { ...d.phys }, scale: d.scale })),
      summary,
      results: run.results,
      strayClicks: this.strayClicks,
    };
    let status = `run ${this.runs} saved in the logs folder`;
    try {
      this.deps.saveResult(aim2FileName(when), record);
    } catch (err) {
      // The summary is in the log line above; the per-target numbers are lost.
      this.deps.log.error("gaze_aim_save_failed", { error: scrubError(String(err), "", this.deps.profileDir) });
      status = `run ${this.runs} NOT saved (see the log)`;
    }
    this.hint = summaryHint(summary, status);
    this.draw();
  }

  /** Each ready window: its buttons, the target if it is there, and the hint (on the target's window, else on the primary's). */
  private draw(): void {
    const target = this.phase === "running" ? (this.run?.current() ?? null) : null;
    const hintOn = target ? target.display : primaryOf(this.layout).id;
    for (const [id, window] of this.windows) {
      if (!this.ready.has(id)) continue;
      let hint: string | null = null;
      if (id === hintOn) hint = target ? targetHint(this.run!.results.length + 1) : this.phase === "pause" ? null : this.hint;
      window.send("aim:show", { buttons: this.buttons.filter((b) => b.display === id), target: target && target.display === id ? target.id : null, hint });
    }
  }
}
