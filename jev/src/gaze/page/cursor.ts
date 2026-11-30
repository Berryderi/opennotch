// Gaze cursor mode's overlay page. On the primary display (?role=tracker) it runs the camera, MediaPipe and the
// microphone, samples the calibration and re-centre dots, and sends the smoothed head point every frame. On every
// display it draws what main sends: the snap ring, the "clicking…" cue, the dot and the pill. Main does all the
// placing, so the page never needs to know the display layout. Browser only: talks to main through
// window.gazeCursor (src/gaze/cursorPreload.ts), never node or electron.
import type { CursorBridge, DrawPayload } from "../../core/gaze/cursorProtocol";
import { CursorPointer } from "../../core/gaze/cursorPointer";
import { FIT_TERMS } from "../../core/gaze/cursorTuning";
import type { Rect } from "../../core/screen/displays";
import { cursorFeatures } from "../../core/gaze/features";
import { blockedHost } from "../../core/gaze/pageLogic";
import { fitHead, MIN_SAMPLES, predict, RECENTRE_MS, recentreOffset, SAMPLE_MS, type HeadFit, type HeadSample, type Point } from "../../core/gaze/pointer";
import type { GazeErrorStage } from "../../core/gaze/protocol";
import { serially } from "../../core/voice";
import { CAL_INTRO_MS, DOT_ATTEMPTS, HeadTracker, sleep, startMic } from "./sensors";

declare global {
  interface Window {
    gazeCursor: CursorBridge;
  }
}

const CAL_FAILED_TEXT = "Couldn't see your face well enough. Check the lighting and that the camera sees you.";

const bridge = window.gazeCursor;
const ringEl = document.querySelector<HTMLDivElement>("#ring")!;
const cueEl = document.querySelector<HTMLDivElement>("#cue")!;
const dotEl = document.querySelector<HTMLDivElement>("#dot")!;
const pillEl = document.querySelector<HTMLParagraphElement>("#pill")!;
const video = document.querySelector<HTMLVideoElement>("#camera")!;

let fit: HeadFit | null = null;
let live: CursorPointer | null = null;
/** The cue being drawn, so its fill restarts only for a new one. */
let cueId: number | null = null;

function fail(stage: GazeErrorStage, err: unknown): void {
  bridge.error({ stage, error: String(err) });
}

// ---------- drawing (every display) ----------

function place(el: HTMLElement, r: Rect | null): void {
  el.hidden = r === null;
  if (r) Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
}

function draw(p: DrawPayload): void {
  place(ringEl, p.ring);
  place(cueEl, p.cue?.rect ?? null);
  if (p.cue && p.cue.id !== cueId) {
    cueEl.style.setProperty("--cue-ms", `${p.cue.ms}ms`);
    cueEl.classList.remove("run");
    // Reading layout here restarts the fill animation.
    void cueEl.offsetWidth;
    cueEl.classList.add("run");
  }
  cueId = p.cue?.id ?? null;
  dotEl.hidden = p.dot === null;
  if (p.dot) Object.assign(dotEl.style, { left: `${p.dot.x}px`, top: `${p.dot.y}px` });
  pillEl.hidden = p.pill === null;
  if (p.pill !== null && pillEl.textContent !== p.pill) pillEl.textContent = p.pill;
}

// ---------- tracking (the primary display's page only) ----------

const tracker =
  new URLSearchParams(location.search).get("role") === "tracker"
    ? new HeadTracker(
        video,
        (now, head) => {
          if (!live) return;
          const at = live.frame(now, head);
          if (at !== undefined) bridge.point({ at });
        },
        fail,
      )
    : null;

/** Every dot in turn (main draws each on its display), then the fit on all their samples. */
async function calibrate(dots: Point[]): Promise<void> {
  if (!tracker) return;
  live = null;
  await sleep(CAL_INTRO_MS);
  const samples: HeadSample[] = [];
  let everyDot = true;
  for (const at of dots) {
    let got: HeadSample[] = [];
    for (let attempt = 0; attempt < DOT_ATTEMPTS && got.length < MIN_SAMPLES; attempt++) {
      bridge.dot({ at });
      got = await tracker.sampleAt(SAMPLE_MS, (head) => ({ f: cursorFeatures(head, FIT_TERMS), x: at.x, y: at.y }));
    }
    // A dot without enough frames would leave that part of the screens out of the fit.
    if (got.length < MIN_SAMPLES) {
      everyDot = false;
      break;
    }
    samples.push(...got);
  }
  bridge.dot({ at: null });
  const next = everyDot ? fitHead(samples) : null;
  if (!next) {
    bridge.calibrateFailed({ error: CAL_FAILED_TEXT });
    return;
  }
  fit = next;
  bridge.calibrated({ fit: next });
}

/** Every activation: a second at the primary display's centre; the average miss becomes the offset. Then live. */
async function recentre(centre: Point): Promise<void> {
  if (!tracker) return;
  live = null;
  const current = fit;
  bridge.dot({ at: centre });
  // Main only asks for this once there is a calibration; without one there is nothing to correct.
  const predictions = current ? await tracker.sampleAt(RECENTRE_MS, (head) => predict(current, cursorFeatures(head, FIT_TERMS))) : [];
  bridge.dot({ at: null });
  const offset = recentreOffset(predictions, centre);
  bridge.recentred({ offset });
  live = current ? new CursorPointer(current, offset, performance.now()) : null;
}

// ---------- start ----------

// The CSP stops MediaPipe's metrics POST before main's request filter sees it; report it so the log shows it.
document.addEventListener("securitypolicyviolation", (e) => bridge.blocked({ host: blockedHost(e.blockedURI) }));

/** The tracker is ready once the camera and MediaPipe run (false if either failed, already reported); a draw page at once. */
const started: Promise<boolean> = tracker ? tracker.start() : Promise.resolve(true);
void started.then((ok) => {
  if (ok) bridge.ready();
});

/** Calibration and re-centre never overlap, and wait for the camera and model. */
const queue = serially();
function whenStarted(job: () => Promise<void>): void {
  void queue(async () => {
    if (await started) await job();
  });
}

bridge.onInit((init) => {
  fit = init.calibration;
  if (tracker && init.mic) void started.then((ok) => (ok ? startMic((batch) => bridge.audio(batch), fail) : undefined));
});
bridge.onCalibrate(({ dots }) => whenStarted(() => calibrate(dots)));
bridge.onRecentre(({ centre }) => whenStarted(() => recentre(centre)));
bridge.onDraw(draw);
