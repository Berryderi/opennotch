// Voice control's overlay page. The page on the primary display (?role=audio) also runs the microphone; every page
// draws what main sends: the pill, the screen banner, the number badges and the "clicking..." cue. Main does all the
// placing, so the page never needs to know the display layout. Text is set with textContent only. Browser only: talks
// to main through window.voiceControl (src/control/preload.ts), never node or electron.
import { parseControlDraw, parseControlInit, type ControlBridge, type ControlDrawPayload } from "../../core/control/pageProtocol";
import type { Rect } from "../../core/screen/displays";
import { startMic } from "../../gaze/page/mic";

declare global {
  interface Window {
    voiceControl: ControlBridge;
  }
}

const bridge = window.voiceControl;
const pillEl = document.querySelector<HTMLParagraphElement>("#pill")!;
const pillTextEl = document.querySelector<HTMLSpanElement>("#pill-text")!;
const bannerEl = document.querySelector<HTMLParagraphElement>("#banner")!;
const badgesEl = document.querySelector<HTMLDivElement>("#badges")!;
const cueEl = document.querySelector<HTMLDivElement>("#cue")!;

/** The cue being drawn, so its fill restarts only for a new one. */
let cueId: number | null = null;

function place(el: HTMLElement, r: Rect): void {
  Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function drawPill(pill: ControlDrawPayload["pill"], speaking: boolean): void {
  pillEl.hidden = pill === null;
  if (pill === null) return;
  setText(pillTextEl, pill.text);
  pillEl.dataset.tone = pill.tone;
  // A long pill (the PC agent's answer, or the exact thing it asks to confirm) wraps: it is shown in full, never cut.
  pillEl.classList.toggle("long", pill.long === true);
  pillEl.classList.toggle("speaking", speaking);
}

function drawCue(cue: ControlDrawPayload["cue"]): void {
  cueEl.hidden = cue === null;
  if (cue) {
    place(cueEl, cue.rect);
    if (cue.id !== cueId) {
      cueEl.style.setProperty("--cue-ms", `${cue.ms}ms`);
      cueEl.classList.remove("run");
      // Reading layout here restarts the fill animation.
      void cueEl.offsetWidth;
      cueEl.classList.add("run");
    }
  }
  cueId = cue?.id ?? null;
}

/** Reuses the label elements, so a screen with 99 badges does not rebuild them on every update. */
function drawBadges(badges: ControlDrawPayload["badges"]): void {
  while (badgesEl.childElementCount > badges.length) badgesEl.lastElementChild!.remove();
  badges.forEach((badge, i) => {
    let el = badgesEl.children[i] as HTMLDivElement | undefined;
    if (!el) {
      el = document.createElement("div");
      el.className = "badge";
      badgesEl.append(el);
    }
    setText(el, String(badge.n));
    Object.assign(el.style, { left: `${badge.rect.x}px`, top: `${badge.rect.y}px` });
  });
}

function draw(raw: unknown): void {
  // Main is trusted; this only keeps a bug there from drawing half a screen.
  const p = parseControlDraw(raw);
  if (!p) return;
  drawPill(p.pill, p.speaking);
  bannerEl.hidden = p.banner === null;
  if (p.banner !== null) setText(bannerEl, p.banner);
  drawCue(p.cue);
  drawBadges(p.badges);
}

bridge.onDraw(draw);
bridge.onInit((raw) => {
  const init = parseControlInit(raw);
  if (!init?.mic) return;
  void startMic((batch) => bridge.audio(batch), (stage, err) => bridge.error({ stage, error: String(err) }));
});
// Last: the listeners above are in place, so main may send control:init as soon as it hears this.
bridge.ready();
