// Aim test v2's window: draws this display's buttons, marks the target, says which button received a real click, and
// passes the test's keys to main. Main runs the targets and the timing. Browser only: window.gazeAim.
import type { AimBridge, AimButton, AimKey, AimShowPayload } from "../../core/gaze/aim2";

declare global {
  interface Window {
    gazeAim: AimBridge;
  }
}

const KEYS: Record<string, AimKey> = { " ": "space", Escape: "escape", r: "r", R: "r", c: "c", C: "c" };

const bridge = window.gazeAim;
const field = document.querySelector<HTMLDivElement>("#buttons")!;
const hintEl = document.querySelector<HTMLParagraphElement>("#hint")!;
let drawn = "";
const els = new Map<number, HTMLButtonElement>();

function makeButton(b: AimButton): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "aim-button";
  // Never focusable: Space must reach main, not "press" a focused button.
  el.tabIndex = -1;
  el.addEventListener("mousedown", (e) => e.preventDefault());
  // Only a real click counts (the helper's SendInput, or a hand on the mouse, which main tells apart by time).
  el.addEventListener("click", (e) => {
    if (e.isTrusted) bridge.clicked({ id: b.id });
  });
  Object.assign(el.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.size}px`, height: `${b.size}px` });
  return el;
}

function show(p: AimShowPayload): void {
  const key = p.buttons.map((b) => b.id).join(",");
  if (key !== drawn) {
    drawn = key;
    els.clear();
    field.replaceChildren(
      ...p.buttons.map((b) => {
        const el = makeButton(b);
        els.set(b.id, el);
        return el;
      }),
    );
  }
  for (const [id, el] of els) el.classList.toggle("target", id === p.target);
  hintEl.hidden = p.hint === null;
  if (p.hint !== null && hintEl.textContent !== p.hint) hintEl.textContent = p.hint;
}

window.addEventListener("keydown", (e) => {
  const key = KEYS[e.key];
  if (!key) return;
  e.preventDefault();
  // A held key repeats, and must never answer the next target.
  if (e.repeat) return;
  bridge.key({ key });
});
window.addEventListener("keyup", (e) => {
  if (e.key === " ") e.preventDefault();
});
bridge.onShow(show);
bridge.ready();
