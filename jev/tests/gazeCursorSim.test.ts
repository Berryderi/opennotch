// End-to-end SIMULATION of gaze cursor mode, without Electron: synthetic head-pose streams (seeded noise, drift,
// blinks, sudden hand moves) go through the real pure modules in the controller's order:
//   fitHead (cursor calibration dots) -> CursorPointer (features, fit, re-centre offset, smoothing)
//   -> clampToLayout (two displays) -> snapTarget (synthetic UI Automation items, 10 Hz lookups with latency)
//   -> HandGuard + a fake mouse -> cueAnchor/cueHolds -> cursorStep (keyword commands, idle, lock).
// `Sim.onPoint/lookUp/moveTo/command` mirror src/gaze/cursorController.ts line for line; the controller itself
// needs Electron, so it is not imported. Everything is seeded: the same numbers every run.
import { afterAll, describe, expect, it } from "vitest";
import { GAZE_IDLE_DEFAULT_MS } from "../src/core/config";
import type { CursorCommand } from "../src/core/screen/commands";
import { calibrationDots, fitsLayout, parseCursorCalibration, type CursorCalibration } from "../src/core/gaze/cursorCalibration";
import { cursorStep, initialCursorState, type CursorEffect, type CursorEvent, type CursorState, type CursorStepOpts } from "../src/core/gaze/cursorState";
import { CursorPointer } from "../src/core/gaze/cursorPointer";
import { CLICK_CUE_MS, CUE_BOX_PX, CUE_ESCAPE_PX, CUE_MARGIN_PX, FIT_TERMS, HAND_RELEASE_MS, LOOKUP_REFRESH_MS, NEAR_MOVE_PX, POINTER_HISTORY_MS, PRE_SPEECH_MS, SNAP_DWELL_MS, SNAP_HOLD_PX, SNAP_HYSTERESIS, SNAP_RADIUS_PX, UIA_RATE_HZ } from "../src/core/gaze/cursorTuning";
import { cueAnchor } from "../src/core/gaze/cue";
import { centre, clampToLayout, contains, displayAt, layoutFrom, roundPoint, type Layout, type Rect } from "../src/core/screen/displays";
import { cursorFeatures } from "../src/core/gaze/features";
import { HandGuard, type HandStep, type PointerReply } from "../src/core/gaze/hand";
import { NO_FACE_MS } from "../src/core/gaze/pageLogic";
import { fitHead, predict, recentreOffset, type HeadFit, type HeadSample, type Point } from "../src/core/gaze/pointer";
import { distanceToRect, pointerTarget, sameRect, SnapDwell, snapTarget, type Clickable } from "../src/core/gaze/snap";

// ---------- this PC: secondary x=-1920,y=3 (3 px lower than the primary), primary 0,0; both 1920x1080 at 100 % ----------

const SECONDARY = { id: 2, bounds: { x: -1920, y: 3, width: 1920, height: 1080 }, scaleFactor: 1 };
const PRIMARY = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
const LAYOUT: Layout = layoutFrom([PRIMARY, SECONDARY], 1, (r) => ({ ...r }));
const SEC_RECT: Rect = LAYOUT[0]!.phys;
const PRI_RECT: Rect = LAYOUT[1]!.phys;
const DESKTOP = { x0: -1920, y0: 0, x1: 1920, y1: 1083 };

// ---------- seeded randomness ----------

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(r: () => number): () => number {
  return () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

// ---------- synthetic head: true screen point <-> the two head features (an invertible, slightly cross-coupled map) ----------

const truthFeatures = (p: Point): [number, number] => [0.02 + p.x / 6000 + p.y / 300_000, (p.y - 540) / 5000 - p.x / 400_000];

/** Per-frame head noise in screen px: white jitter (cut by the 0.3 smoothing) plus a slow wander the smoothing cannot remove. */
const WHITE_PX = 28;
const WANDER_PX = 9;
const WANDER_KEEP = 0.97;
const FRAME_MS = 33; // 30 fps
const TICK_MS = 1000;
const LOOKUP_LATENCY_MS = 80; // the spike measured 19-182 ms median
const ACTION_MS = 30;

function calibrateFit(seed: number, noisePx = 12): HeadFit {
  const g = gaussian(rng(seed));
  const samples: HeadSample[] = [];
  for (const dot of calibrationDots(LAYOUT)) {
    for (let i = 0; i < 25; i++) {
      samples.push({ f: cursorFeatures(truthFeatures({ x: dot.x + g() * noisePx, y: dot.y + g() * noisePx }), FIT_TERMS), x: dot.x, y: dot.y });
    }
  }
  const fit = fitHead(samples);
  if (!fit) throw new Error("calibration fit failed");
  return fit;
}

/** The re-centre step at the primary's centre: the average miss of 30 frames, as the page measures it. */
function recentreFor(fit: HeadFit, seed: number, drift: Point = { x: 0, y: 0 }): Point {
  const g = gaussian(rng(seed));
  const at = centre(PRI_RECT);
  const preds = Array.from({ length: 30 }, () => predict(fit, cursorFeatures(truthFeatures({ x: at.x + drift.x + g() * WHITE_PX * 0.4, y: at.y + drift.y + g() * WHITE_PX * 0.4 }), FIT_TERMS)));
  return recentreOffset(preds, at);
}

const FIT = calibrateFit(1);
const OFFSET = recentreFor(FIT, 2);

// ---------- the simulated session: the controller's pipeline, minus Electron ----------

interface SimOpts {
  seed: number;
  /** The synthetic clickables on screen. Empty list (or snap:false) means nothing ever snaps. */
  world?: readonly Clickable[];
  snap?: boolean;
  hysteresis?: number;
  listening?: boolean;
  idleMs?: number;
  /** Extra head drift in px per second (added to where the head really points). */
  driftPerS?: Point;
  start?: Point;
  /** Head noise in screen px: white jitter per frame and slow wander (defaults WHITE_PX, WANDER_PX). */
  white?: number;
  wander?: number;
}

interface Act {
  command: CursorCommand;
  at: Point;
  t: number;
}

class Sim {
  now = 0;
  state: CursorState = initialCursorState();
  readonly stepOpts: CursorStepOpts;
  /** Where the user's head really points (screen px). */
  intent: Point;
  private wander = { x: 0, y: 0 };
  private readonly noise: () => number;
  private readonly cp: CursorPointer;
  private readonly world: readonly Clickable[];
  private readonly hysteresis: number;
  readonly hand = new HandGuard(HAND_RELEASE_MS);
  mouse: Point = { x: 960, y: 540 };
  gaze: Point | null = null;
  snapped: Clickable | null = null;
  private readonly dwell = new SnapDwell();
  items: Clickable[] = [];
  noFace = false;
  sensors = false;
  // lookups
  private lookup = { busy: false, lastAt: Number.NEGATIVE_INFINITY, at: null as Point | null, pending: null as { due: number; items: Clickable[]; at: Point } | null };
  // timers
  private cueDueAt: number | null = null;
  private actionDueAt: number | null = null;
  private nextTickAt = TICK_MS;
  // records
  readonly acts: Act[] = [];
  readonly pills: string[] = [];
  readonly logs: { event: string; fields: Record<string, unknown> }[] = [];
  readonly placements: Point[] = [];
  readonly cueAnchors: Rect[] = [];
  /** Pointer targets over the last POINTER_HISTORY_MS (mirrors the controller's session.history). */
  private history: { t: number; target: Point; snapped: Clickable | null }[] = [];
  snapSwitches = 0;
  moveCalls = 0;
  frameResults: (Point | null | undefined)[] = [];

  constructor(private readonly o: SimOpts) {
    this.noise = gaussian(rng(o.seed));
    this.world = o.snap === false ? [] : (o.world ?? []);
    this.hysteresis = o.hysteresis ?? SNAP_HYSTERESIS;
    this.intent = o.start ?? centre(PRI_RECT);
    // Long runs are not meant to time out; the idle tests pass the real 2 minutes.
    this.stepOpts = { idleMs: o.idleMs ?? Number.POSITIVE_INFINITY, cueMs: CLICK_CUE_MS, cueMarginPx: CUE_MARGIN_PX, cueEscapePx: CUE_ESCAPE_PX, hasCalibration: true, listening: o.listening ?? true };
    this.cp = new CursorPointer(FIT, OFFSET, 0);
  }

  /** Hotkey, then the re-centre finishes: gaze is on. */
  start(): this {
    this.dispatch({ type: "toggle" });
    this.dispatch({ type: "recentred" });
    return this;
  }

  dispatch(event: CursorEvent): void {
    const r = cursorStep(this.state, event, this.now, this.stepOpts);
    this.state = r.state;
    for (const e of r.effects) this.run(e);
  }

  private run(e: CursorEffect): void {
    switch (e.type) {
      case "startSensors":
        this.sensors = true;
        return;
      case "stopSensors":
        // Gaze off tears the session down: its timers die with it.
        this.sensors = false;
        this.cueDueAt = null;
        this.actionDueAt = null;
        return;
      case "showCue":
        this.cueDueAt = this.now + e.ms; // replaces any cue already showing
        this.cueAnchors.push(e.anchor);
        return;
      case "hideCue":
        this.cueDueAt = null;
        return;
      case "act":
        this.acts.push({ command: e.command, at: { ...this.mouse }, t: this.now });
        this.actionDueAt = this.now + ACTION_MS;
        return;
      case "showPill":
        this.pills.push(e.kind);
        return;
      case "log":
        this.logs.push({ event: e.event, fields: e.fields });
        return;
    }
  }

  get mode(): string {
    return this.state.mode;
  }

  /** The user says a command (the keyword spotter heard it). Mirrors cursorController.commandNow. */
  say(command: CursorCommand): void {
    this.issue(command, null);
  }

  /** An external command (the voice controller): acts where the pointer was PRE_SPEECH_MS before the phrase began. Mirrors CursorController.command. */
  sayAt(command: CursorCommand, heardAt: number): boolean {
    if (this.state.mode !== "on") return false;
    const t = heardAt - PRE_SPEECH_MS;
    let found: { t: number; target: Point; snapped: Clickable | null } | null = null;
    for (const e of this.history) {
      if (e.t > t) break;
      found = e;
    }
    return this.issue(command, found ?? this.history[0] ?? null);
  }

  private issue(command: CursorCommand, past: { target: Point; snapped: Clickable | null } | null): boolean {
    const now = past ? { pointer: past.target, snapped: past.snapped } : { pointer: this.snapped ? centre(this.snapped.rect) : this.gaze, snapped: this.snapped };
    const pointer = this.hand.holding ? this.hand.pointer() : now.pointer;
    if (!pointer) {
      this.logs.push({ event: "gaze_command_ignored", fields: { command, reason: "no_pointer" } });
      return false;
    }
    const snapped = this.hand.holding ? null : (now.snapped?.rect ?? null);
    this.dispatch({ type: "command", command, anchor: cueAnchor(snapped, pointer, CUE_BOX_PX) });
    const cue = this.state.cue;
    if (cue && !this.hand.holding) this.moveTo(roundPoint(clampToLayout(LAYOUT, centre(cue.anchor))));
    return true;
  }

  /** The physical mouse is moved by the user's hand. */
  handMove(to: Point): void {
    this.mouse = { ...to };
  }

  /** One camera frame (33 ms). face=false: a blink, a turn away, or the face is lost. */
  step(face = true): void {
    this.now += FRAME_MS;
    // timers first
    if (this.lookup.pending && this.now >= this.lookup.pending.due) {
      const p = this.lookup.pending;
      this.lookup.pending = null;
      this.lookup.busy = false;
      this.lookup.at = p.at;
      this.items = p.items;
    }
    if (this.cueDueAt !== null && this.now >= this.cueDueAt) {
      this.cueDueAt = null;
      this.watchHand(); // the controller checks the hand before it lets the click go
      this.dispatch({ type: "cueDue" });
    }
    if (this.actionDueAt !== null && this.now >= this.actionDueAt) {
      this.actionDueAt = null;
      // the screen has probably changed: the controller forgets what it found
      this.lookup.at = null;
      this.items = [];
      this.snapped = null;
      this.dwell.reset();
      this.dispatch({ type: "actionResult", ok: true });
    }
    if (this.sensors && this.now >= this.nextTickAt) {
      this.nextTickAt += TICK_MS;
      this.watchHand();
      this.dispatch({ type: "tick" });
    }
    // the head: always draw the same four numbers per frame so two conditions stay comparable
    const nw = { x: this.noise(), y: this.noise() };
    const nj = { x: this.noise(), y: this.noise() };
    if (!this.sensors) return;
    const k = Math.sqrt(1 - WANDER_KEEP * WANDER_KEEP) * (this.o.wander ?? WANDER_PX);
    this.wander = { x: WANDER_KEEP * this.wander.x + k * nw.x, y: WANDER_KEEP * this.wander.y + k * nw.y };
    const d = this.o.driftPerS ?? { x: 0, y: 0 };
    const sec = this.now / 1000;
    const white = this.o.white ?? WHITE_PX;
    const head = face
      ? truthFeatures({ x: this.intent.x + this.wander.x + white * nj.x + d.x * sec, y: this.intent.y + this.wander.y + white * nj.y + d.y * sec })
      : null;
    const out = this.cp.frame(this.now, head);
    this.frameResults.push(out);
    if (out === undefined) return;
    if (out === null) {
      this.noFace = true;
      this.watchHand();
      return;
    }
    this.noFace = false;
    this.onPoint(out);
  }

  run_(frames: number, face = true): void {
    for (let i = 0; i < frames; i++) this.step(face);
  }
  forMs(ms: number, face = true): void {
    this.run_(Math.ceil(ms / FRAME_MS), face);
  }

  // ---- mirrors of cursorController.onPoint / lookUp / moveTo / onMoved ----

  private onPoint(at: Point): void {
    if (this.state.mode !== "on") return;
    const p = clampToLayout(LAYOUT, at);
    this.gaze = p;
    this.lookUp(p);
    const cue = this.state.cue;
    if (cue && !this.hand.holding) {
      // the cue holds the pointer on its anchor; only a gaze point well away cancels it
      this.moveTo(roundPoint(clampToLayout(LAYOUT, centre(cue.anchor))));
      this.dispatch({ type: "pointer", at: p, source: "gaze" });
      return;
    }
    const before = this.snapped;
    const steady = this.hysteresis !== 0; // the "without" runs of the flicker comparison use none of the steadying
    this.snapped = this.dwell.choose(this.items, p, this.snapped, this.now, SNAP_RADIUS_PX, this.hysteresis, steady ? SNAP_HOLD_PX : 0, steady ? SNAP_DWELL_MS : 0);
    if (before && this.snapped && !sameRect(before.rect, this.snapped.rect)) this.snapSwitches++;
    const target = roundPoint(clampToLayout(LAYOUT, pointerTarget(this.snapped, p)));
    this.history.push({ t: this.now, target, snapped: this.snapped });
    while (this.history.length > 1 && this.now - this.history[0]!.t > POINTER_HISTORY_MS) this.history.shift();
    this.moveTo(target);
    this.dispatch(this.hand.holding ? { type: "pointer", at: this.hand.pointer() ?? target, source: "hand" } : { type: "pointer", at: p, source: "gaze" });
  }

  private lookUp(p: Point): void {
    if (this.lookup.busy || this.now - this.lookup.lastAt < 1000 / UIA_RATE_HZ) return;
    if (this.lookup.at && this.now - this.lookup.lastAt < LOOKUP_REFRESH_MS && Math.hypot(p.x - this.lookup.at.x, p.y - this.lookup.at.y) < NEAR_MOVE_PX) return;
    const at = roundPoint(p);
    this.lookup.busy = true;
    this.lookup.lastAt = this.now;
    // The helper answers "clickables within the radius of `at`" with fresh objects, after its latency.
    const items = this.world.filter((c) => distanceToRect(at, c.rect) <= SNAP_RADIUS_PX).map((c) => ({ type: c.type, rect: { ...c.rect } }));
    this.lookup.pending = { due: this.now + LOOKUP_LATENCY_MS, items, at };
  }

  /** A guarded move to where gaze last put the pointer: it only notices a hand that took the mouse. */
  private watchHand(): void {
    const at = this.hand.pointer();
    if (at) this.moveTo(at, false);
  }

  private moveTo(target: Point, record = true): void {
    this.moveCalls++;
    const step: HandStep = this.hand.next(target, this.now);
    let reply: PointerReply;
    if (step.kind === "move") {
      // The helper moves only if the pointer is still where gaze left it (null: regardless).
      const there = step.expect === null || (step.expect.x === this.mouse.x && step.expect.y === this.mouse.y);
      if (there) {
        this.mouse = { ...step.to };
        if (record) this.placements.push({ ...step.to });
      }
      reply = { moved: there, at: { ...this.mouse } };
    } else {
      reply = { moved: false, at: { ...this.mouse } };
    }
    const wasHolding = this.hand.holding;
    this.hand.onReply(step, reply, this.now);
    if (this.hand.holding !== wasHolding) this.logs.push({ event: "gaze_hand", fields: { holding: this.hand.holding } });
    if (this.hand.holding) this.dispatch({ type: "pointer", at: reply.at, source: "hand" });
  }
}

// ---------- synthetic clickables ----------

type Kind = "isolated24" | "dense24" | "nested24" | "big80";
interface Target {
  kind: Kind;
  rect: Rect;
}
const rectAround = (c: Point, w: number, h: number): Rect => ({ x: c.x - w / 2, y: c.y - h / 2, w, h });
const button = (rect: Rect, type = "Button"): Clickable => ({ type, rect });

/** Nine targets on a 3x3 grid of one display, each with the clutter its kind needs. */
function buildWorld(d: Rect): { targets: Target[]; items: Clickable[] } {
  const kinds: Kind[] = ["isolated24", "dense24", "big80", "nested24", "isolated24", "dense24", "big80", "isolated24", "dense24"];
  const fr = [0.12, 0.5, 0.88];
  const targets: Target[] = [];
  const items: Clickable[] = [];
  let i = 0;
  for (const fy of fr) {
    for (const fx of fr) {
      const c = roundPoint({ x: d.x + fx * d.w, y: d.y + fy * d.h });
      const kind = kinds[i++]!;
      let rect: Rect;
      if (kind === "isolated24") {
        rect = rectAround(c, 24, 24);
        items.push(button(rect), button(rectAround({ x: c.x + 110, y: c.y + 20 }, 60, 28))); // a toolbar item 110 px away
      } else if (kind === "dense24") {
        // A row of five 24 px buttons 8 px apart; the middle one is the target.
        const row = [-2, -1, 0, 1, 2].map((k) => rectAround({ x: c.x + k * 32, y: c.y }, 24, 24));
        rect = row[2]!;
        items.push(...row.map((r) => button(r)));
      } else if (kind === "nested24") {
        // A 260x40 list row with a 24 px button at its right end: both hold a gaze point on the button.
        rect = rectAround(c, 24, 24);
        items.push(button({ x: c.x - 230, y: c.y - 20, w: 260, h: 40 }, "ListItem"), button(rect));
      } else {
        rect = rectAround(c, 80, 32);
        items.push(button(rect));
      }
      targets.push({ kind, rect });
    }
  }
  return { targets, items };
}

const WORLDS = { secondary: buildWorld(SEC_RECT), primary: buildWorld(PRI_RECT) };
const ALL_ITEMS = [...WORLDS.secondary.items, ...WORLDS.primary.items];

/** Head noise presets: REALISTIC is ~1 degree of head-pointing wobble (about 15 px of error at a 60 cm viewing distance); CALM is a steady head. */
interface Noise {
  white: number;
  wander: number;
}
const REALISTIC: Noise = { white: WHITE_PX, wander: WANDER_PX };
const CALM: Noise = { white: 12, wander: 3 };

// ---------- (a) aiming at 9 targets per display ----------

const AIM_ROUNDS = 30;
const DWELL_FRAMES = 50; // 1.65 s on each target before "click it"
const BLINK_EVERY = 90; // frames; each blink drops 4 frames

interface Tally {
  hit: number;
  n: number;
}
type Rates = Record<Kind | "all", Tally>;
const newRates = (): Rates => ({ isolated24: { hit: 0, n: 0 }, dense24: { hit: 0, n: 0 }, nested24: { hit: 0, n: 0 }, big80: { hit: 0, n: 0 }, all: { hit: 0, n: 0 } });
const rate = (t: Tally): number => (t.n === 0 ? 0 : t.hit / t.n);
const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;

function runAim(snap: boolean, hysteresis = SNAP_HYSTERESIS): { rates: Rates; byDisplay: Record<"secondary" | "primary", Tally>; sim: Sim } {
  const sim = new Sim({ seed: 11, world: ALL_ITEMS, snap, hysteresis }).start();
  const order = rng(77);
  const blink = rng(78);
  const rates = newRates();
  const byDisplay = { secondary: { hit: 0, n: 0 }, primary: { hit: 0, n: 0 } };
  let frame = 0;
  for (let round = 0; round < AIM_ROUNDS; round++) {
    for (const name of ["secondary", "primary"] as const) {
      const targets = [...WORLDS[name].targets];
      for (let i = targets.length - 1; i > 0; i--) {
        const j = Math.floor(order() * (i + 1));
        [targets[i], targets[j]] = [targets[j]!, targets[i]!];
      }
      for (const t of targets) {
        sim.intent = centre(t.rect);
        let blinking = 0;
        for (let f = 0; f < DWELL_FRAMES; f++, frame++) {
          if (frame % BLINK_EVERY === 0 && blink() < 0.7) blinking = 4;
          sim.step(blinking-- <= 0);
        }
        const hit = contains(t.rect, sim.mouse);
        for (const tally of [rates[t.kind], rates.all, byDisplay[name]]) {
          tally.n++;
          if (hit) tally.hit++;
        }
      }
    }
  }
  if (sim.mode !== "on") throw new Error("the aiming run ended early: gaze is " + sim.mode);
  return { rates, byDisplay, sim };
}

const SNAPPED = runAim(true);
const RAW = runAim(false);

// ---------- (b) flicker between neighbours ----------

function runBoundary(hysteresis: number, atCentre: boolean, noise: Noise = REALISTIC): { switches: number; seconds: number } {
  const row = WORLDS.primary.targets.find((t) => t.kind === "dense24")!;
  const c = centre(row.rect);
  const start = atCentre ? c : { x: c.x + 16, y: c.y }; // x+16: the gap between the middle button and its right neighbour
  const sim = new Sim({ seed: 21, world: WORLDS.primary.items, hysteresis, start, ...noise }).start();
  sim.run_(30); // settle
  sim.snapSwitches = 0;
  const frames = 300;
  sim.run_(frames);
  return { switches: sim.snapSwitches, seconds: (frames * FRAME_MS) / 1000 };
}

// ---------- (c) the click cue ----------

interface ClickTrial {
  clicked: boolean;
  onTarget: boolean;
  cancelled: boolean;
}
function clickTrial(seed: number, target: Target, items: Clickable[], mode: "hold" | "leave", noise: Noise): ClickTrial {
  const sim = new Sim({ seed, world: items, start: centre(target.rect), ...noise }).start();
  sim.run_(45); // aim, settle, snap
  sim.say("click");
  if (mode === "hold") {
    sim.forMs(CLICK_CUE_MS + 200);
  } else {
    sim.forMs(100);
    sim.intent = { x: sim.intent.x + 400, y: sim.intent.y + 250 }; // the head turns well away from the target (far past CUE_ESCAPE_PX)
    sim.forMs(CLICK_CUE_MS + 200);
  }
  const a = sim.acts[0];
  return { clicked: sim.acts.length === 1 && a!.command === "click", onTarget: !!a && contains(target.rect, a.at), cancelled: sim.pills.includes("cancelled") && sim.acts.length === 0 };
}

function clickTrials(mode: "hold" | "leave", kind: Kind, worldName: "secondary" | "primary", n: number, noise: Noise = REALISTIC): { ok: number; n: number; onTarget: number } {
  const w = WORLDS[worldName];
  const targets = w.targets.filter((t) => t.kind === kind);
  let ok = 0;
  let onTarget = 0;
  for (let i = 0; i < n; i++) {
    const r = clickTrial(100 + i, targets[i % targets.length]!, w.items, mode, noise);
    if (mode === "hold" ? r.clicked && r.onTarget : r.cancelled) ok++;
    if (r.clicked && r.onTarget) onTarget++;
  }
  return { ok, n, onTarget };
}

const HOLD_ISO = clickTrials("hold", "isolated24", "secondary", 60);
const HOLD_DENSE = clickTrials("hold", "dense24", "primary", 60);
const HOLD_DENSE_CALM = clickTrials("hold", "dense24", "primary", 60, CALM);
const LEAVE_ISO = clickTrials("leave", "isolated24", "secondary", 60);
const BOUNDARY_NOISE_LEVELS = [CALM, { white: 20, wander: 6 }, REALISTIC].map((n) => ({ n, withH: runBoundary(SNAP_HYSTERESIS, true, n), without: runBoundary(0, true, n) }));
const LEAVE_DENSE = clickTrials("leave", "dense24", "primary", 60);

// ---------- report ----------

afterAll(() => {
  const row = (label: string, a: Rates): Record<string, string> => ({
    run: label,
    isolated24: pct(rate(a.isolated24)),
    dense24: pct(rate(a.dense24)),
    nested24: pct(rate(a.nested24)),
    big80: pct(rate(a.big80)),
    all: pct(rate(a.all)),
  });
  console.log("\nGaze cursor simulation: hit rates (pointer inside the target at 'click it'), seeded, white noise %dpx + wander %dpx", WHITE_PX, WANDER_PX);
  console.table([row("with snapping", SNAPPED.rates), row("no snapping", RAW.rates)]);
  console.log(
    `by display (snapping): secondary ${pct(rate(SNAPPED.byDisplay.secondary))}, primary ${pct(rate(SNAPPED.byDisplay.primary))}; ` +
      `(no snapping): secondary ${pct(rate(RAW.byDisplay.secondary))}, primary ${pct(rate(RAW.byDisplay.primary))}`,
  );
  console.log(
    "snap switches per second resting on a dense button's centre (hysteresis / none), by head noise: " +
      BOUNDARY_NOISE_LEVELS.map((l) => `white ${l.n.white}px+wander ${l.n.wander}px: ${(l.withH.switches / l.withH.seconds).toFixed(2)} / ${(l.without.switches / l.without.seconds).toFixed(2)}`).join("; "),
  );
  console.log(
    `held click lands on its target: isolated 24px ${HOLD_ISO.onTarget}/${HOLD_ISO.n}, dense 24px (8px apart) ${HOLD_DENSE.onTarget}/${HOLD_DENSE.n} (calm head ${HOLD_DENSE_CALM.onTarget}/${HOLD_DENSE_CALM.n}); ` +
      `cancelled when head leaves: isolated ${LEAVE_ISO.ok}/${LEAVE_ISO.n}, dense ${LEAVE_DENSE.ok}/${LEAVE_DENSE.n}`,
  );
});

// =====================================================================================================================

describe("calibration fit over both displays", () => {
  it("has 5 dots on the primary and 5 on the secondary, all on their own display", () => {
    const dots = calibrationDots(LAYOUT);
    expect(dots).toHaveLength(10);
    expect(dots.slice(0, 5).every((p) => contains(PRI_RECT, p))).toBe(true);
    expect(dots.slice(5).every((p) => contains(SEC_RECT, p))).toBe(true);
  });

  it("predicts unseen points on both displays to within 20 px (noise-free head)", () => {
    let worst = 0;
    for (const d of [SEC_RECT, PRI_RECT]) {
      for (const fx of [0.05, 0.3, 0.7, 0.95]) {
        for (const fy of [0.05, 0.5, 0.95]) {
          const truth = { x: d.x + fx * d.w, y: d.y + fy * d.h };
          const p = predict(FIT, cursorFeatures(truthFeatures(truth), FIT_TERMS));
          worst = Math.max(worst, Math.hypot(p.x - OFFSET.x - truth.x, p.y - OFFSET.y - truth.y));
        }
      }
    }
    expect(worst).toBeLessThan(20);
  });

  it("round-trips through the saved shape and is rejected on a different layout", () => {
    const cal: CursorCalibration = { version: 1, terms: FIT_TERMS, fit: FIT, displays: LAYOUT.map((d) => d.phys) };
    const back = parseCursorCalibration(JSON.parse(JSON.stringify(cal)));
    expect(back).not.toBeNull();
    expect(fitsLayout(back!, LAYOUT)).toBe(true);
    const moved = layoutFrom([PRIMARY, { ...SECONDARY, bounds: { ...SECONDARY.bounds, y: 0 } }], 1, (r) => ({ ...r }));
    expect(fitsLayout(back!, moved)).toBe(false);
  });

  it("re-centring absorbs a head offset present at activation", () => {
    const drift = { x: 90, y: -60 };
    const offset = recentreFor(FIT, 5, drift);
    const p = predict(FIT, cursorFeatures(truthFeatures({ x: 960 + drift.x, y: 540 + drift.y }), FIT_TERMS));
    const fixed = { x: p.x - offset.x, y: p.y - offset.y };
    expect(Math.hypot(fixed.x - 960, fixed.y - 540)).toBeLessThan(15);
  });
});

describe("(a) aiming at 9 targets on each display", () => {
  const s = SNAPPED.rates;
  const r = RAW.rates;

  it(`snapping beats no snapping overall: ${pct(rate(s.all))} vs ${pct(rate(r.all))}`, () => {
    expect(rate(s.all)).toBeGreaterThan(rate(r.all) + 0.15);
  });

  it(`isolated 24 px buttons: ${pct(rate(s.isolated24))} snapped vs ${pct(rate(r.isolated24))} raw`, () => {
    expect(rate(s.isolated24)).toBeGreaterThanOrEqual(0.95);
    expect(rate(r.isolated24)).toBeLessThan(0.6); // the point of snapping: raw head noise cannot hit a 24 px button
  });

  it(`24 px buttons 8 px apart: ${pct(rate(s.dense24))} snapped vs ${pct(rate(r.dense24))} raw (snapping must not make it worse)`, () => {
    expect(rate(s.dense24)).toBeGreaterThanOrEqual(rate(r.dense24));
    expect(rate(s.dense24)).toBeGreaterThanOrEqual(0.5);
  });

  it(`80x32 buttons: ${pct(rate(s.big80))} snapped vs ${pct(rate(r.big80))} raw`, () => {
    expect(rate(s.big80)).toBeGreaterThanOrEqual(0.95);
    expect(rate(s.big80)).toBeGreaterThanOrEqual(rate(r.big80));
  });

  it(`24 px button at the end of a wide list row: ${pct(rate(s.nested24))} snapped vs ${pct(rate(r.nested24))} raw (not worse than raw)`, () => {
    expect(rate(s.nested24)).toBeGreaterThanOrEqual(rate(r.nested24));
  });

  it(`both displays work alike: secondary ${pct(rate(SNAPPED.byDisplay.secondary))}, primary ${pct(rate(SNAPPED.byDisplay.primary))}`, () => {
    expect(Math.abs(rate(SNAPPED.byDisplay.secondary) - rate(SNAPPED.byDisplay.primary))).toBeLessThan(0.15);
  });

  it("is deterministic: the same seed gives the same numbers", () => {
    expect(runAim(true).rates.all).toEqual(SNAPPED.rates.all);
  });

  it("snapping never makes a lookup more often than UIA_RATE_HZ allows", () => {
    // Every lookup is 1000/UIA_RATE_HZ ms apart at least: the sim's own counter via placements is not enough, so count by time.
    const sim = new Sim({ seed: 3, world: ALL_ITEMS, start: centre(PRI_RECT) }).start();
    let lookups = 0;
    let last = sim.items;
    for (let i = 0; i < 300; i++) {
      sim.intent = { x: 960 + (i % 2 ? 300 : -300), y: 540 }; // keeps the gaze point moving
      sim.step();
      if (sim.items !== last) {
        lookups++;
        last = sim.items;
      }
    }
    expect(lookups).toBeLessThanOrEqual(Math.ceil((300 * FRAME_MS) / 1000) * UIA_RATE_HZ);
  });
});

describe("snapTarget on nested items and tight neighbours", () => {
  const row: Clickable = button({ x: 0, y: 0, w: 260, h: 40 }, "ListItem");
  const inner: Clickable = button({ x: 230, y: 8, w: 24, h: 24 });
  it("a point inside both goes to the smaller one", () => {
    expect(snapTarget([row, inner], { x: 240, y: 20 }, null, SNAP_RADIUS_PX, SNAP_HYSTERESIS)).toBe(inner);
    expect(snapTarget([inner, row], { x: 240, y: 20 }, row, SNAP_RADIUS_PX, SNAP_HYSTERESIS)).toBe(inner);
  });

  it("24 px buttons 8 px apart: a point in the gap keeps the current one until the other is 20 % closer", () => {
    const a = button({ x: 0, y: 0, w: 24, h: 24 });
    const b = button({ x: 32, y: 0, w: 24, h: 24 });
    expect(snapTarget([a, b], { x: 28, y: 12 }, a, SNAP_RADIUS_PX, SNAP_HYSTERESIS)?.rect).toEqual(a.rect); // 4 vs 4
    expect(snapTarget([a, b], { x: 29, y: 12 }, a, SNAP_RADIUS_PX, SNAP_HYSTERESIS)?.rect).toEqual(b.rect); // 5 vs 3: 3 < 5*0.8
    expect(snapTarget([a, b], { x: 28.2, y: 12 }, a, SNAP_RADIUS_PX, SNAP_HYSTERESIS)?.rect).toEqual(a.rect); // 4.2 vs 3.8: not 20 % closer
  });
});

describe("(b) no flicker between neighbours", () => {
  const withH = runBoundary(SNAP_HYSTERESIS, false);
  const without = runBoundary(0, false);
  const centred = runBoundary(SNAP_HYSTERESIS, true);
  const calmCentred = runBoundary(SNAP_HYSTERESIS, true, CALM);
  const perS = (r: { switches: number; seconds: number }): string => (r.switches / r.seconds).toFixed(2);

  it(`head resting on the gap between two 8 px-apart buttons: ${withH.switches} snap switches in ${withH.seconds.toFixed(0)} s (${perS(withH)}/s) with hysteresis vs ${without.switches} (${perS(without)}/s) without`, () => {
    expect(withH.switches).toBeLessThan(without.switches);
  });

  it(`steady head (12 px jitter) resting on a button's centre: ${calmCentred.switches} switches (${perS(calmCentred)}/s)`, () => {
    // Aiming right at a button, the pointer must stay on it: under one switch every 2 s.
    expect(calmCentred.switches / calmCentred.seconds).toBeLessThan(0.5);
  });

  // Was a defect (fixed by SnapDwell and SNAP_HOLD_PX): with ~15 px of real head wobble the noisy gaze point keeps entering the 24 px
  // neighbours 8 px away, and the 20 % hysteresis cannot stop that (a point inside a neighbour is at distance 0, so any
  // kept item further than 0 loses at once: src/core/gaze/snap.ts, the `best.distance < kept.distance * (1 - hysteresis)` line).
  // The pointer then jumps 32 px between buttons several times a second.
  it(`realistic head wobble resting on a button's centre: ${centred.switches} switches (${perS(centred)}/s), should stay under 0.5/s`, () => {
    expect(centred.switches / centred.seconds).toBeLessThan(0.5);
  });

  it("the pointer sits on the snapped item's centre, not the noisy gaze point", () => {
    const row = WORLDS.primary.targets.find((t) => t.kind === "dense24")!;
    const sim = new Sim({ seed: 31, world: WORLDS.primary.items, start: centre(row.rect) }).start();
    sim.run_(40);
    const snapped = sim.snapped!;
    expect(snapped).not.toBeNull();
    expect(sim.mouse).toEqual(roundPoint(centre(snapped.rect)));
  });
});

describe("(c) the click cue", () => {
  it(`holds head on an isolated 24 px target: ${HOLD_ISO.onTarget}/${HOLD_ISO.n} clicks land on it`, () => {
    expect(HOLD_ISO.onTarget / HOLD_ISO.n).toBeGreaterThanOrEqual(0.95);
  });

  it(`steady head held on a dense 24 px target (8 px apart): ${HOLD_DENSE_CALM.onTarget}/${HOLD_DENSE_CALM.n} clicks land on it`, () => {
    expect(HOLD_DENSE_CALM.onTarget / HOLD_DENSE_CALM.n).toBeGreaterThanOrEqual(0.85);
  });

  // Was a defect (fixed): with realistic wobble the snap flickers to a neighbour during the 500 ms cue; the neighbour's centre is
  // 32 px away, far past CUE_MARGIN_PX (8), so the cue cancels the click ("held still, yet cancelled").
  it(`realistic head held on a dense 24 px target: ${HOLD_DENSE.onTarget}/${HOLD_DENSE.n} clicks land on it (bar: at least 85 %)`, () => {
    expect(HOLD_DENSE.onTarget / HOLD_DENSE.n).toBeGreaterThanOrEqual(0.85);
  });

  it(`head leaves the target mid-cue: ${LEAVE_ISO.ok}/${LEAVE_ISO.n} isolated and ${LEAVE_DENSE.ok}/${LEAVE_DENSE.n} dense clicks cancelled, none sent`, () => {
    expect(LEAVE_ISO.ok).toBe(LEAVE_ISO.n);
    expect(LEAVE_DENSE.ok).toBe(LEAVE_DENSE.n);
  });

  it("a held click is sent no sooner than CLICK_CUE_MS after the command", () => {
    const t = WORLDS.secondary.targets.find((x) => x.kind === "isolated24")!;
    const sim = new Sim({ seed: 41, world: WORLDS.secondary.items, start: centre(t.rect) }).start();
    sim.run_(45);
    const said = sim.now;
    sim.say("click");
    sim.forMs(CLICK_CUE_MS + 100);
    expect(sim.acts).toHaveLength(1);
    expect(sim.acts[0]!.t - said).toBeGreaterThanOrEqual(CLICK_CUE_MS);
    expect(sim.acts[0]!.t - said).toBeLessThan(CLICK_CUE_MS + 2 * FRAME_MS);
    expect(sim.state.cue).toBeNull();
  });

  it("wobble during the cue no longer cancels: the head drifts 100 px off while the ring shows, and the click still lands on the target", () => {
    const t = WORLDS.secondary.targets.find((x) => x.kind === "isolated24")!;
    const sim = new Sim({ seed: 43, world: WORLDS.secondary.items, start: centre(t.rect) }).start();
    sim.run_(45);
    sim.say("click");
    sim.forMs(100);
    sim.intent = { x: sim.intent.x + 80, y: sim.intent.y + 60 };
    sim.forMs(CLICK_CUE_MS + 100);
    expect(sim.pills).not.toContain("cancelled");
    expect(sim.acts).toHaveLength(1);
    expect(contains(t.rect, sim.acts[0]!.at)).toBe(true);
  });

  it("speak-then-click: the head drifts away while the phrase is spoken; the click lands where it was before the phrase began, and acting on 'now' would not", () => {
    const t = WORLDS.secondary.targets.find((x) => x.kind === "isolated24")!;
    const trial = (external: boolean): { clicked: boolean; onTarget: boolean } => {
      const sim = new Sim({ seed: 44, world: WORLDS.secondary.items, start: centre(t.rect), ...CALM }).start();
      sim.run_(60);
      const onset = sim.now;
      sim.intent = { x: sim.intent.x + 130, y: sim.intent.y + 20 }; // the head turns as the user starts to speak
      sim.forMs(700);
      if (external) sim.sayAt("click", onset + PRE_SPEECH_MS);
      else sim.say("click");
      sim.forMs(CLICK_CUE_MS + 100);
      const a = sim.acts[0];
      return { clicked: !!a, onTarget: !!a && contains(t.rect, a.at) };
    };
    expect(trial(true)).toEqual({ clicked: true, onTarget: true });
    expect(trial(false).onTarget).toBe(false);
  });

  it("scrolling and the double/right clicks use the same pointer, scrolls without a cue", () => {
    const t = WORLDS.primary.targets.find((x) => x.kind === "big80")!;
    const sim = new Sim({ seed: 42, world: WORLDS.primary.items, start: centre(t.rect) }).start();
    sim.run_(45);
    sim.say("scrollDown");
    expect(sim.acts.map((a) => a.command)).toEqual(["scrollDown"]);
    expect(sim.cueAnchors).toHaveLength(0);
    sim.forMs(100);
    sim.say("double");
    sim.forMs(CLICK_CUE_MS + 100);
    sim.say("right");
    sim.forMs(CLICK_CUE_MS + 100);
    expect(sim.acts.map((a) => a.command)).toEqual(["scrollDown", "double", "right"]);
    expect(sim.acts.slice(1).every((a) => contains(t.rect, a.at))).toBe(true);
  });
});

describe("(d) the hand wins", () => {
  const target = WORLDS.secondary.targets.find((t) => t.kind === "isolated24")!;
  const c = centre(target.rect);
  const away = { x: c.x + 400, y: c.y + 200 };

  function setup(): Sim {
    const sim = new Sim({ seed: 51, world: WORLDS.secondary.items, start: c }).start();
    sim.run_(45);
    return sim;
  }

  it("the mouse moved mid-cue cancels the click; gaze does not take the pointer back until it has been still for HAND_RELEASE_MS", () => {
    const sim = setup();
    expect(contains(target.rect, sim.mouse)).toBe(true);
    sim.say("click");
    sim.forMs(150);
    sim.handMove(away);
    const movedAt = sim.now;
    sim.step();
    expect(sim.hand.holding).toBe(true);
    expect(sim.state.cue).toBeNull();
    expect(sim.pills).toContain("cancelled");
    expect(sim.logs).toContainEqual({ event: "gaze_action", fields: { command: "click", ok: false, reason: "cancelled" } });
    // The head stays on the target, the hand stays still: the pointer stays where the hand put it...
    while (sim.now - movedAt < HAND_RELEASE_MS - 2 * FRAME_MS) {
      sim.step();
      expect(sim.mouse).toEqual(away);
    }
    expect(sim.acts).toHaveLength(0);
    // ...and returns to gaze only after the release time.
    let resumedAfter = -1;
    for (let i = 0; i < 30 && resumedAfter < 0; i++) {
      sim.step();
      if (!sim.hand.holding) resumedAfter = sim.now - movedAt;
    }
    expect(resumedAfter).toBeGreaterThanOrEqual(HAND_RELEASE_MS);
    expect(resumedAfter).toBeLessThanOrEqual(HAND_RELEASE_MS + 3 * FRAME_MS);
    sim.run_(5);
    expect(contains(target.rect, sim.mouse)).toBe(true);
    expect(sim.acts).toHaveLength(0); // the cancelled click never fires afterwards
  });

  it("a mouse that keeps moving keeps the pointer; gaze returns HAND_RELEASE_MS after the last movement", () => {
    const sim = setup();
    let lastMove = sim.now;
    for (let i = 0; i < 10; i++) {
      sim.handMove({ x: away.x - 30 * i, y: away.y + 10 * i });
      lastMove = sim.now;
      sim.forMs(400);
      expect(sim.hand.holding).toBe(true);
      expect(sim.mouse).toEqual({ x: away.x - 30 * i, y: away.y + 10 * i });
    }
    let resumedAfter = -1;
    for (let i = 0; i < 80 && resumedAfter < 0; i++) {
      sim.step();
      if (!sim.hand.holding) resumedAfter = sim.now - lastMove;
    }
    expect(resumedAfter).toBeGreaterThanOrEqual(HAND_RELEASE_MS);
    expect(resumedAfter).toBeLessThanOrEqual(HAND_RELEASE_MS + 4 * FRAME_MS);
  });

  it("a command while the hand holds the mouse clicks where the hand left it, with a plain box cue", () => {
    const sim = setup();
    sim.handMove(away);
    sim.forMs(300);
    expect(sim.hand.holding).toBe(true);
    sim.say("click");
    expect(sim.cueAnchors.at(-1)).toEqual(cueAnchor(null, away, CUE_BOX_PX));
    sim.forMs(CLICK_CUE_MS + 100);
    expect(sim.acts).toHaveLength(1);
    expect(sim.acts[0]!.at).toEqual(away);
  });

  it("the very first frame never reads as a hand move (no earlier position to differ from)", () => {
    const sim = new Sim({ seed: 52, world: WORLDS.secondary.items, start: c }).start();
    sim.mouse = { x: 5, y: 5 }; // wherever the mouse happened to be at activation
    sim.step();
    expect(sim.hand.holding).toBe(false);
    expect(sim.mouse).not.toEqual({ x: 5, y: 5 });
  });
});

describe("(e) no face", () => {
  it("the hand takes the mouse while no face frames arrive: the waiting click is cancelled, not sent where the hand left the pointer", () => {
    const t = WORLDS.primary.targets.find((x) => x.kind === "isolated24")!;
    const sim = new Sim({ seed: 62, world: WORLDS.primary.items, start: centre(t.rect) }).start();
    sim.run_(45);
    sim.say("click");
    sim.forMs(100, false);
    sim.handMove({ x: centre(t.rect).x + 300, y: centre(t.rect).y });
    sim.forMs(CLICK_CUE_MS + 100, false);
    expect(sim.acts).toHaveLength(0);
    expect(sim.pills).toContain("cancelled");
  });

  it("10 s without a face: pointer stays put, sent null exactly once after NO_FACE_MS, and a command still acts at the pointer", () => {
    const t = WORLDS.primary.targets.find((x) => x.kind === "isolated24")!;
    const sim = new Sim({ seed: 61, world: WORLDS.primary.items, start: centre(t.rect) }).start();
    sim.run_(45);
    const parked = { ...sim.mouse };
    const moves = sim.placements.length;
    const calls = sim.moveCalls;
    const from = sim.frameResults.length;
    const t0 = sim.now;
    sim.forMs(10_000, false);
    const results = sim.frameResults.slice(from);
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(results.filter((r) => r !== undefined && r !== null)).toHaveLength(0);
    // the null arrives once NO_FACE_MS has passed since the last face
    const nullIndex = results.findIndex((r) => r === null);
    expect((nullIndex + 1) * FRAME_MS).toBeGreaterThanOrEqual(NO_FACE_MS);
    expect((nullIndex + 1) * FRAME_MS).toBeLessThanOrEqual(NO_FACE_MS + FRAME_MS);
    expect(sim.noFace).toBe(true);
    expect(sim.mouse).toEqual(parked);
    expect(sim.placements).toHaveLength(moves);
    // only the guarded pointer checks (one a second, one on the null) go to the helper, and none of them moves it
    expect(sim.moveCalls - calls).toBeLessThanOrEqual(12);
    expect(sim.now - t0).toBeGreaterThanOrEqual(10_000);
    expect(sim.mode).toBe("on");
    // "click it" with no face: the cue sits on the snapped item and the click lands where the pointer is
    sim.say("click");
    expect(sim.cueAnchors.at(-1)).toEqual(t.rect);
    sim.forMs(CLICK_CUE_MS + 100, false);
    expect(sim.acts).toHaveLength(1);
    expect(sim.acts[0]!.at).toEqual(parked);
    expect(contains(t.rect, sim.acts[0]!.at)).toBe(true);
  });

  it("blinks (under NO_FACE_MS) send nothing and keep the pointer", () => {
    const sim = new Sim({ seed: 62, world: WORLDS.primary.items, start: centre(WORLDS.primary.targets[4]!.rect) }).start();
    sim.run_(45);
    const parked = { ...sim.mouse };
    const from = sim.frameResults.length;
    sim.run_(6, false); // ~200 ms
    expect(sim.frameResults.slice(from).every((r) => r === undefined)).toBe(true);
    expect(sim.mouse).toEqual(parked);
    expect(sim.noFace).toBe(false);
  });

  it("the head returning after a long absence moves the pointer again", () => {
    const sim = new Sim({ seed: 63, world: WORLDS.primary.items, start: centre(WORLDS.primary.targets[4]!.rect) }).start();
    sim.run_(45);
    sim.forMs(5000, false);
    expect(sim.noFace).toBe(true);
    sim.intent = centre(WORLDS.primary.targets[0]!.rect);
    sim.run_(40);
    expect(sim.noFace).toBe(false);
    expect(contains(WORLDS.primary.targets[0]!.rect, sim.mouse)).toBe(true);
  });

  it("a click is not cancelled by a lost face (no pointer events arrive)", () => {
    const t = WORLDS.primary.targets.find((x) => x.kind === "isolated24")!;
    const sim = new Sim({ seed: 64, world: WORLDS.primary.items, start: centre(t.rect) }).start();
    sim.run_(45);
    sim.say("click");
    sim.forMs(CLICK_CUE_MS + 100, false);
    expect(sim.acts).toHaveLength(1);
  });
});

describe("(f) idle and lock", () => {
  const IDLE = GAZE_IDLE_DEFAULT_MS.cursor;

  it("2 minutes with no command turns gaze off by itself, not a second before", () => {
    const sim = new Sim({ seed: 71, idleMs: IDLE, world: ALL_ITEMS }).start();
    expect(IDLE).toBe(120_000);
    const t0 = sim.now;
    while (sim.now - t0 < IDLE - 2 * TICK_MS) sim.step();
    expect(sim.mode).toBe("on");
    while (sim.mode === "on" && sim.now - t0 < IDLE + 3 * TICK_MS) sim.step();
    expect(sim.mode).toBe("off");
    expect(sim.now - t0).toBeGreaterThanOrEqual(IDLE);
    expect(sim.now - t0).toBeLessThanOrEqual(IDLE + TICK_MS + FRAME_MS);
    expect(sim.sensors).toBe(false);
    expect(sim.logs).toContainEqual({ event: "gaze_off", fields: { reason: "idle" } });
  });

  it("a command restarts the idle clock, even a scroll", () => {
    const sim = new Sim({ seed: 72, idleMs: IDLE, world: ALL_ITEMS }).start();
    while (sim.now < 100_000) sim.step();
    sim.say("scrollUp");
    const said = sim.now;
    while (sim.now < said + IDLE - 2 * TICK_MS) sim.step();
    expect(sim.mode).toBe("on"); // would be off at 120 s without the command
    while (sim.mode === "on" && sim.now < said + IDLE + 3 * TICK_MS) sim.step();
    expect(sim.mode).toBe("off");
    expect(sim.now - said).toBeGreaterThanOrEqual(IDLE);
  });

  it("no face does not keep gaze on past the idle time", () => {
    const sim = new Sim({ seed: 73, idleMs: IDLE, world: ALL_ITEMS }).start();
    sim.forMs(IDLE + 3 * TICK_MS, false);
    expect(sim.mode).toBe("off");
  });

  it("the idle clock waits for the keyword listener (no listener: no timeout)", () => {
    const sim = new Sim({ seed: 74, idleMs: IDLE, world: ALL_ITEMS, listening: false }).start();
    sim.forMs(IDLE * 2, true);
    expect(sim.mode).toBe("on");
    expect(sim.state.idleSince).toBeNull();
    sim.dispatch({ type: "listening" });
    sim.forMs(IDLE + 3 * TICK_MS);
    expect(sim.mode).toBe("off");
  });

  it("locking the session turns gaze off from on, from a waiting click, and from every earlier mode; a late cue timer does nothing", () => {
    const sim = new Sim({ seed: 75, idleMs: IDLE, world: WORLDS.primary.items, start: centre(WORLDS.primary.targets[4]!.rect) }).start();
    sim.run_(45);
    sim.say("click");
    sim.forMs(100);
    expect(sim.state.cue).not.toBeNull();
    sim.dispatch({ type: "locked" });
    expect(sim.mode).toBe("off");
    expect(sim.state).toEqual(initialCursorState());
    expect(sim.sensors).toBe(false);
    expect(sim.logs).toContainEqual({ event: "gaze_off", fields: { reason: "locked" } });
    sim.forMs(1000);
    expect(sim.acts).toHaveLength(0);
    expect(cursorStep(sim.state, { type: "cueDue" }, sim.now, sim.stepOpts).effects).toEqual([]);
    expect(cursorStep(sim.state, { type: "command", command: "click", anchor: { x: 0, y: 0, w: 24, h: 24 } }, sim.now, sim.stepOpts).effects).toEqual([]);
    for (const mode of ["calibrating", "recentring"] as const) {
      expect(cursorStep({ ...initialCursorState(), mode }, { type: "locked" }, 0, sim.stepOpts).state.mode).toBe("off");
    }
    expect(cursorStep(initialCursorState(), { type: "locked" }, 0, sim.stepOpts).effects).toEqual([]);
  });

  it("the screens changing turns gaze off with a message", () => {
    const sim = new Sim({ seed: 76, world: ALL_ITEMS }).start();
    sim.run_(10);
    sim.dispatch({ type: "displaysChanged" });
    expect(sim.mode).toBe("off");
    expect(sim.pills).toContain("error");
    expect(sim.logs).toContainEqual({ event: "gaze_off", fields: { reason: "displays" } });
  });
});

describe("(g) the pointer stays on the desktop", () => {
  const onDesktop = (p: Point): boolean => displayAt(LAYOUT, p) !== null;

  /** A head that sweeps far past every edge, with spikes, over 60 s. */
  function wildSim(world: readonly Clickable[]): Sim {
    const sim = new Sim({ seed: 81, world }).start();
    const g = gaussian(rng(82));
    for (let i = 0; i < 60 * 30; i++) {
      if (i % 20 === 0) sim.intent = { x: g() * 3500, y: 540 + g() * 2500 };
      sim.step();
    }
    return sim;
  }

  it("raw gaze (nothing to snap to) never leaves a display, including the 3 px gap above the secondary", () => {
    const sim = wildSim([]);
    expect(sim.placements.length).toBeGreaterThan(1000);
    expect(sim.placements.filter((p) => !onDesktop(p))).toEqual([]);
    const xs = sim.placements.map((p) => p.x);
    const ys = sim.placements.map((p) => p.y);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(DESKTOP.x0);
    expect(Math.max(...xs)).toBeLessThan(DESKTOP.x1);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(DESKTOP.y0);
    expect(Math.max(...ys)).toBeLessThan(DESKTOP.y1);
    // the head did go past the edges: the clamp pinned the pointer to them
    expect(xs.some((x) => x === DESKTOP.x0)).toBe(true);
  });

  it("clampToLayout puts points in the gap onto a display (secondary top, primary bottom, far outside)", () => {
    for (const p of [{ x: -500, y: 0 }, { x: -500, y: 2.9 }, { x: -1920, y: -50 }, { x: 500, y: 1082 }, { x: 5000, y: 5000 }, { x: -9000, y: -9000 }]) {
      expect(onDesktop(clampToLayout(LAYOUT, p))).toBe(true);
    }
    expect(clampToLayout(LAYOUT, { x: -500, y: 0 })).toEqual({ x: -500, y: 3 });
  });

  // Was a defect (fixed by clamping the target): src/gaze/cursorController.ts onPoint clamps the gaze point to the displays but then moves the pointer to
  // the snapped item's centre without clamping again. UI Automation reports a button's whole rectangle even when half of it is
  // off the screen's edge (or in the secondary's 3 px offset gap), so its centre can lie off every display.
  it("with snapping on and buttons half off the screen's edge, the pointer is still clamped onto the desktop", () => {
    // UI Automation reports a button's full rectangle even when half of it is off the screen (or in the secondary's 3 px offset gap).
    const straddlers: Clickable[] = [
      button({ x: -1000, y: -12, w: 40, h: 24 }), // centre y=0: the gap above the secondary
      button({ x: -1950, y: 500, w: 40, h: 24 }), // centre x=-1930: left of the desktop
      button({ x: 400, y: 1070, w: 40, h: 24 }), // centre y=1082: below the primary
      button({ x: 1910, y: 300, w: 40, h: 24 }), // centre x=1930: right of the desktop
    ];
    const sim = wildSim([...ALL_ITEMS, ...straddlers]);
    expect(sim.placements.filter((p) => !onDesktop(p))).toEqual([]);
  });

  it("with snapping on and only fully-visible clickables near the edges, the pointer stays on a display", () => {
    const inside: Clickable[] = [
      button({ x: -1000, y: 3, w: 40, h: 24 }), // flush with the secondary's top edge
      button({ x: -1920, y: 500, w: 40, h: 24 }),
      button({ x: 400, y: 1056, w: 40, h: 24 }), // flush with the primary's bottom edge
      button({ x: 1880, y: 300, w: 40, h: 24 }),
    ];
    const sim = wildSim([...ALL_ITEMS, ...inside]);
    expect(sim.placements.filter((p) => !onDesktop(p))).toEqual([]);
  });
});

describe("a mixed session: drift, blinks, hand moves, commands", () => {
  it("drift of 1 px/s: snapping holds the hit rate on isolated 24 px targets in the first 20 s, raw aiming does not", () => {
    const t = WORLDS.secondary.targets.filter((x) => x.kind === "isolated24");
    const run = (snap: boolean): number[] => {
      const sim = new Sim({ seed: 91, world: WORLDS.secondary.items, snap, driftPerS: { x: 1, y: 0.6 } }).start();
      const out: number[] = [];
      let hits = 0;
      let n = 0;
      for (let round = 0; round < 30; round++) {
        for (const x of t) {
          sim.intent = centre(x.rect);
          sim.run_(40);
          n++;
          if (contains(x.rect, sim.mouse)) hits++;
        }
        if (round % 5 === 4) {
          out.push(hits / n); // one value per 20 s of drift (5 rounds x 3 targets x 40 frames)
          hits = 0;
          n = 0;
        }
      }
      return out;
    };
    const snapped = run(true);
    const raw = run(false);
    console.log(`drift 1 px/s, isolated 24px hit rate per 20 s window: snapped ${snapped.map(pct).join(" / ")}; raw ${raw.map(pct).join(" / ")}`);
    expect(snapped).toHaveLength(6);
    expect(snapped[0]!).toBeGreaterThan(raw[0]!);
    expect(snapped[0]!).toBeGreaterThanOrEqual(0.7);
    // as the drift grows (no mid-session re-centre exists) the hits fall away: the decoy 110 px off becomes the nearer item
    expect(snapped[5]!).toBeLessThan(snapped[0]!);
  });

  it("a 60 s session with blinks, two hand grabs and three commands: always on a display, hand always wins, every click lands where the pointer was", () => {
    const w = WORLDS.primary;
    const sim = new Sim({ seed: 92, world: ALL_ITEMS, start: centre(w.targets[0]!.rect) }).start();
    const blink = rng(93);
    const handAt = new Set([600, 1300]);
    const handPos: Point[] = [];
    let handUntil = -1;
    for (let i = 0; i < 60 * 30; i++) {
      if (i % 60 === 0) sim.intent = centre(w.targets[(i / 60) % 9]!.rect);
      if (handAt.has(i)) {
        const p = { x: 300 + i % 500, y: 400 };
        sim.handMove(p);
        handPos.push(p);
        handUntil = sim.now + HAND_RELEASE_MS;
      }
      if (i === 400 || i === 1000 || i === 1500) sim.say(i === 1000 ? "double" : "click");
      sim.step(blink() > 0.03);
      if (handUntil > 0 && sim.now < handUntil - 2 * FRAME_MS && sim.now > handUntil - HAND_RELEASE_MS + 2 * FRAME_MS) {
        expect(sim.mouse).toEqual(handPos.at(-1));
      }
    }
    expect(sim.placements.filter((p) => !displayAt(LAYOUT, p))).toEqual([]);
    expect(sim.logs.filter((l) => l.event === "gaze_hand")).toHaveLength(4); // grabbed, released, grabbed, released
    expect(sim.mode).toBe("on");
    // no click or double was sent while a cue was cancelled: every act has a matching gaze_command
    const commands = sim.logs.filter((l) => l.event === "gaze_command").length;
    expect(sim.acts.length).toBeLessThanOrEqual(commands);
  });
});
