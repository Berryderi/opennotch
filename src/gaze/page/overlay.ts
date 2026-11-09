// Gaze overlay page: camera → MediaPipe face landmarker → head angles → highlight ring, plus the
// calibration and re-centre dots and the microphone stream for the keyword spotter. Ported from the
// spike probe (spike/gaze/gaze.js); all maths is in src/core/gaze/pointer.ts, pageLogic.ts and aim.ts.
// In aim-test mode (`--gaze-aim-test`) it also runs the probe's 9-target aim test, with Space for "open".
// Browser only: talks to main through window.gaze (src/gaze/preload.ts), never node or electron.
import { AIM_PAUSE_MS, AIM_TARGETS, AIM_TIMEOUT_MS, AimFocus, aimKeyAction, aimTargetResult, pickTargets, summarise, type AimPhase, type AimSummary, type AimTargetResult } from "../../core/gaze/aim";
import type { DesktopIcon } from "../../core/gaze/icons";
import { blockedHost, calibrationFor, LivePointer, type LiveFrame } from "../../core/gaze/pageLogic";
import {
  fitHead,
  HEAD_CAL,
  MIN_SAMPLES,
  predict,
  RECENTRE_MS,
  recentreOffset,
  SAMPLE_MS,
  type HeadFit,
  type HeadSample,
  type Point,
} from "../../core/gaze/pointer";
import type { GazeBridge, GazeErrorStage } from "../../core/gaze/protocol";
import { serially } from "../../core/voice";
import { CAL_INTRO_MS, DOT_ATTEMPTS, HeadTracker, sleep, startMic } from "./sensors";

declare global {
  interface Window {
    gaze: GazeBridge;
  }
}

/** Room for the label under the icon image: the ring is the icon's box grown this much downwards (the probe's drawing). */
const LABEL_PX = 28;

const CAL_TEXT = `Point your nose at each dot: turn your head a little, your eyes can follow. ${HEAD_CAL.length} dots.`;
const CAL_FAILED_TEXT = "Couldn't see your face well enough. Check the lighting and that the camera sees you.";
const RECENTRE_TEXT = "Point your nose at the dot";
const NO_FACE_TEXT = "No face — look at the screen";

/**
 * Windows can refuse the overlay the foreground (seen when started from a terminal): the page then
 * believes it has focus while keys go to the other app. A click on the overlay always hands it the keyboard.
 */
const AIM_START_TEXT = "Aim test: click the screen, then press Space to start";
const AIM_NO_ICONS_TEXT = "Aim test: there are no desktop icons to aim at. Esc to end.";
/** Shown after the hint while the window doesn't have the keyboard: a Space press would go to another app. */
const AIM_NO_KEYBOARD_TEXT = "Click the screen first: keys aren't reaching the test";
const aimTargetText = (n: number, of: number): string => `Target ${n} of ${of}: move the blue highlight onto the orange icon, then press Space`;
function aimSummaryText(s: AimSummary): string {
  const lost = s.focusLost > 0 ? ` · lost the keyboard ${s.focusLost}×` : "";
  return (
    // Whether main saved it is in the pill: only main knows.
    `Aim test: right icon ${s.hits} · median time ${s.medianHitMs ?? "–"} ms · wrong icon ${s.wrongIcon} · ran out of time ${s.timedOut}${lost}. ` +
    "R run again · C recalibrate · Esc end"
  );
}

type Mode = "starting" | "idle" | "calibrating" | "recentring" | "live";

const ringEl = document.querySelector<HTMLDivElement>("#ring")!;
const dotEl = document.querySelector<HTMLDivElement>("#dot")!;
const pillEl = document.querySelector<HTMLParagraphElement>("#pill")!;
const hintEl = document.querySelector<HTMLParagraphElement>("#hint")!;
const iconsEl = document.querySelector<HTMLDivElement>("#icons")!;
const video = document.querySelector<HTMLVideoElement>("#camera")!;

let mode: Mode = "starting";
let screenSize = { w: window.innerWidth, h: window.innerHeight };
let fit: HeadFit | null = null;
let icons: DesktopIcon[] = [];
/** The status line main sent; calibration, re-centre and "no face" show their own text over it. */
let mainPill = "";
let noFace = false;
let live: LivePointer | null = null;
/** The icon the ring is on, if any: what a Space press in the aim test is scored against. */
let highlighted: DesktopIcon | null = null;

// Aim test state (set by gaze:init; false in normal gaze mode).
let aimTest = false;
let aimPhase: AimPhase = "busy";
/** The instruction line without the "keys aren't reaching the test" warning. */
let hintText = "";
/** Called by a Space press while a target (or the start prompt) is waiting for one. */
let spaceWaiter: (() => void) | null = null;
const focus = new AimFocus();
let iconEls: HTMLDivElement[] = [];
let iconsArrived!: () => void;
/** Main reads the icons alongside the camera; a run cannot pick targets before they are here. */
const iconsReady = new Promise<void>((resolve) => (iconsArrived = resolve));

function fail(stage: GazeErrorStage, err: unknown): void {
  window.gaze.error({ stage, error: String(err) });
}

/** Each frame's head angles drive the ring while the pointer is live. */
const tracker = new HeadTracker(video, (now, head) => {
  if (mode === "live" && live) render(live.frame(now, head, icons));
}, fail);

// ---------- drawing ----------

function updatePill(): void {
  const text = mode === "calibrating" ? CAL_TEXT : mode === "recentring" ? RECENTRE_TEXT : mode === "live" && noFace ? NO_FACE_TEXT : mainPill;
  if (pillEl.textContent !== text) pillEl.textContent = text;
  pillEl.hidden = text === "";
}

/** Around the icon image and its label (the probe's drawing): the ring and the aim test's boxes. */
function placeOnIcon(el: HTMLElement, icon: DesktopIcon): void {
  Object.assign(el.style, { left: `${icon.x}px`, top: `${icon.y + LABEL_PX / 2}px`, width: `${icon.w}px`, height: `${icon.h + LABEL_PX}px` });
}

function showRing(icon: DesktopIcon | null): void {
  highlighted = icon;
  ringEl.hidden = icon === null;
  if (icon) placeOnIcon(ringEl, icon);
}

function showDot(p: Point | null): void {
  dotEl.hidden = p === null;
  if (p) Object.assign(dotEl.style, { left: `${p.x}px`, top: `${p.y}px` });
}

function updateHint(): void {
  const text = hintText !== "" && !document.hasFocus() ? `${hintText} · ${AIM_NO_KEYBOARD_TEXT}` : hintText;
  if (hintEl.textContent !== text) hintEl.textContent = text;
  hintEl.hidden = text === "";
}

function showHint(text: string): void {
  hintText = text;
  updateHint();
}

function drawIconBoxes(): void {
  iconEls = icons.map((icon) => {
    const el = document.createElement("div");
    el.className = "icon";
    placeOnIcon(el, icon);
    return el;
  });
  iconsEl.replaceChildren(...iconEls);
}

function markTarget(target: number | null): void {
  iconEls.forEach((el, i) => el.classList.toggle("target", i === target));
}

function enter(next: Mode): void {
  mode = next;
  if (next !== "live") {
    live = null;
    noFace = false;
    showRing(null);
    // As the probe: the icon boxes are off during the dots.
    iconsEl.replaceChildren();
  }
  updatePill();
}

function render(frame: LiveFrame): void {
  showRing(frame.ring);
  noFace = frame.noFace;
  updatePill();
  if (frame.send) window.gaze.highlight(frame.send);
}

// ---------- calibration and re-centre ----------

/** First use: HEAD_CAL "point your nose" dots, then the ridge fit. */
async function calibrate(): Promise<void> {
  enter("calibrating");
  await sleep(CAL_INTRO_MS);
  const samples: HeadSample[] = [];
  let everyDot = true;
  for (const [fx, fy] of HEAD_CAL) {
    const at = { x: fx * screenSize.w, y: fy * screenSize.h };
    let got: HeadSample[] = [];
    for (let attempt = 0; attempt < DOT_ATTEMPTS && got.length < MIN_SAMPLES; attempt++) {
      showDot(at);
      got = await tracker.sampleAt(SAMPLE_MS, (head) => ({ f: head, x: at.x, y: at.y }));
    }
    // A dot without enough frames would leave that corner of the screen out of the fit.
    if (got.length < MIN_SAMPLES) {
      everyDot = false;
      break;
    }
    samples.push(...got);
  }
  showDot(null);
  enter("idle");
  const next = everyDot ? fitHead(samples) : null;
  if (!next) {
    window.gaze.calibrateFailed({ error: CAL_FAILED_TEXT });
    return;
  }
  fit = next;
  window.gaze.calibrated({ calibration: calibrationFor(next, screenSize) });
}

/** Every activation: a second at the centre dot; the average miss becomes the offset. Then the pointer goes live. */
async function recentre(): Promise<void> {
  enter("recentring");
  const centre = { x: screenSize.w / 2, y: screenSize.h / 2 };
  const current = fit;
  showDot(centre);
  // Main only asks for this once there is a calibration; without one there is nothing to correct.
  const predictions = current ? await tracker.sampleAt(RECENTRE_MS, (head) => predict(current, head)) : [];
  showDot(null);
  const offset = recentreOffset(predictions, centre);
  window.gaze.recentred({ offset });
  enter("live");
  live = current ? new LivePointer(current, offset, performance.now()) : null;
}

// ---------- aim test ----------

/** Resolves true on a Space press, or false after `timeoutMs` (null: waits for as long as it takes). */
function waitForSpace(timeoutMs: number | null): Promise<boolean> {
  return new Promise((resolve) => {
    const timer =
      timeoutMs === null
        ? undefined
        : setTimeout(() => {
            spaceWaiter = null;
            resolve(false);
          }, timeoutMs);
    spaceWaiter = () => {
      clearTimeout(timer);
      spaceWaiter = null;
      resolve(true);
    };
  });
}

/**
 * Before the first run, and again whenever the window has lost the keyboard since the last key:
 * nothing is timed until a Space press has actually reached the page.
 */
async function startPrompt(): Promise<void> {
  if (focus.keyboardProven) return;
  aimPhase = "waiting";
  showHint(AIM_START_TEXT);
  await waitForSpace(null);
  aimPhase = "busy";
  showHint("");
}

/** The probe's aimTest: each target waits up to AIM_TIMEOUT_MS for Space, scored against the live pointer's highlight. */
async function aimRun(): Promise<void> {
  await iconsReady;
  const targets = pickTargets(icons, AIM_TARGETS);
  if (targets.length === 0) {
    showHint(AIM_NO_ICONS_TEXT);
    aimPhase = "done";
    return;
  }
  drawIconBoxes();
  focus.startRun();
  const results: AimTargetResult[] = [];
  for (const [n, target] of targets.entries()) {
    // Only Space presses count, so the instruction stays on screen the whole run.
    showHint(aimTargetText(n + 1, targets.length));
    markTarget(target);
    const shownAt = performance.now();
    aimPhase = "running";
    const pressed = await waitForSpace(AIM_TIMEOUT_MS);
    aimPhase = "busy";
    const at = highlighted ? icons.indexOf(highlighted) : -1;
    results.push(aimTargetResult(target, at, pressed ? performance.now() - shownAt : null));
    await sleep(AIM_PAUSE_MS);
  }
  markTarget(null);
  const summary = summarise(results, focus.endRun());
  window.gaze.aimResult({ summary, results });
  showHint(aimSummaryText(summary));
  aimPhase = "done";
}

/** The feature's re-centre, then (aim test) the 9 targets: main's gaze:recentre, and R after a run. */
async function recentreThenAim(): Promise<void> {
  await recentre();
  if (aimTest) await aimRun();
}

function onAimKey(e: KeyboardEvent): void {
  if (!aimTest) return;
  // Any key that arrives proves the keyboard reaches the page.
  focus.key();
  const action = aimKeyAction(e.key, e.repeat, aimPhase);
  if (!action) return;
  e.preventDefault();
  switch (action) {
    case "start":
    case "space":
      spaceWaiter?.();
      return;
    case "again":
      aimPhase = "busy";
      showHint("");
      whenStarted(recentreThenAim);
      return;
    case "recalibrate":
      // Main runs it through gaze mode's own states: gaze:calibrate, then gaze:recentre.
      aimPhase = "busy";
      showHint("");
      window.gaze.aimCommand({ command: "recalibrate" });
      return;
    case "end":
      window.gaze.aimCommand({ command: "end" });
      return;
  }
}

window.addEventListener("keydown", onAimKey);
window.addEventListener("focus", updateHint);
window.addEventListener("blur", () => {
  focus.blur();
  updateHint();
});

// ---------- start ----------

/** Camera, then MediaPipe; `gaze:ready` once both work. False if either failed (already reported). The microphone waits for gaze:init. */
async function start(): Promise<boolean> {
  if (!(await tracker.start())) return false;
  enter("idle");
  window.gaze.ready();
  return true;
}

// The CSP stops MediaPipe's metrics POST before main's request filter sees it; report it so the log shows it.
// Registered before start() so nothing MediaPipe does is missed.
document.addEventListener("securitypolicyviolation", (e) => window.gaze.blocked({ host: blockedHost(e.blockedURI) }));

const started = start();
/** Calibration, re-centre and aim runs never overlap, and wait for the camera and model (and, in the aim test, a Space press that proves the keyboard). */
const queue = serially();
function whenStarted(job: () => Promise<void>): void {
  void queue(async () => {
    if (!(await started)) return;
    if (aimTest) await startPrompt();
    await job();
  });
}

window.gaze.onInit((payload) => {
  screenSize = payload.screen;
  fit = payload.calibration;
  aimTest = payload.aimTest;
  document.body.classList.toggle("aim", aimTest);
  // The aim test uses Space for "open": the microphone is never opened (main's permission check refuses it too).
  if (!aimTest) void started.then((ok) => (ok ? startMic((batch) => window.gaze.audio(batch), fail) : undefined));
});
window.gaze.onIcons((payload) => {
  icons = payload.icons;
  iconsArrived();
});
window.gaze.onCalibrate(() => whenStarted(calibrate));
window.gaze.onRecentre(() => whenStarted(recentreThenAim));
window.gaze.onPill((payload) => {
  mainPill = payload.text;
  updatePill();
});
