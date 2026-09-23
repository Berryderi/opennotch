import type { JevBridge, Resolution, ResolveReply } from "../core/types";
import { applyResult, cycle, initialState, markSent, moveFocus, reopened, submit, type Chip, type PopupState } from "./state";

declare global {
  interface Window {
    jev: JevBridge;
  }
}

/** Pause after the last keystroke before asking Jev for a preview. */
const DEBOUNCE_MS = 250;
const STATUS_WORDS: Record<Resolution["status"], string> = { green: "sure", amber: "unsure", none: "no match" };
const LOG_HINT = "Details are in the log (tray icon → Open logs folder).";

const input = document.querySelector<HTMLInputElement>("#q")!;
const chipsEl = document.querySelector<HTMLUListElement>("#chips")!;
const hintEl = document.querySelector<HTMLParagraphElement>("#hint")!;

let state: PopupState = initialState();
let timer: number | undefined;
let budgetReached: ResolveReply["budgetReached"] = null;

function span(className: string, text = ""): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  el.textContent = text;
  return el;
}

function chipElement(chip: Chip, focused: boolean): HTMLLIElement {
  const { resolution } = chip;
  const text = resolution.status === "none" ? `No match for "${resolution.item}"` : resolution.options[chip.selected]!.label;
  const li = document.createElement("li");
  li.className = `chip ${resolution.status}${focused ? " focused" : ""}`;
  li.setAttribute("aria-label", `${text}, ${STATUS_WORDS[resolution.status]}`);
  li.append(span("dot"), span("label", text));
  if (resolution.options.length > 1) li.append(span("count", `${chip.selected + 1}/${resolution.options.length}`));
  if (resolution.source === "memory") li.append(span("tag", "remembered"));
  return li;
}

function hintText(): string {
  if (!state.text.trim()) return "Try: chrome on school, rocket league, claude";
  if (state.sent > state.shown) return "Matching…";
  if (state.armed) return "Hollow dots are unsure. Enter again to open anyway, or Tab and ↑↓ to change.";
  if (state.offline && budgetReached) {
    const period = budgetReached === "day" ? "Today's" : "This month's";
    return `${period} Jev budget is used up, so this is local matching · Enter open · ↑↓ change · Esc close`;
  }
  if (state.offline) return "Jev unreachable, using local matching · Enter open · Tab select · ↑↓ change · Esc close";
  return "Enter open · Tab select · ↑↓ change · Del forget · Esc close";
}

function render(): void {
  chipsEl.replaceChildren(...state.chips.map((c, i) => chipElement(c, i === state.focus)));
  hintEl.textContent = hintText();
}

function send(): void {
  state = markSent(state, input.value);
  const id = state.sent;
  if (!state.text.trim()) {
    state = applyResult(state, id, [], false);
    render();
    return;
  }
  render();
  window.jev
    .resolve(id, state.text)
    .then((reply) => {
      if (reply.id === state.sent) budgetReached = reply.budgetReached;
      state = applyResult(state, reply.id, reply.resolutions, reply.offline);
      render();
      if (state.submitPending && state.shown === state.sent) onEnter();
    })
    .catch(() => {
      hintEl.textContent = `Couldn't match that. Keep typing to try again. ${LOG_HINT}`;
    });
}

function onEnter(): void {
  if (input.value !== state.text) {
    window.clearTimeout(timer);
    send();
  }
  const { state: next, action } = submit(state);
  state = next;
  render();
  if (action.kind !== "launch") return;
  window.jev
    .launch(action.request)
    .then((outcomes) => {
      const failed = outcomes.filter((o) => !o.ok);
      if (failed.length === 0) {
        window.jev.hide();
        return;
      }
      hintEl.textContent = `Couldn't open ${failed.map((f) => f.label).join(", ")}. ${LOG_HINT}`;
    })
    .catch(() => {
      hintEl.textContent = `Couldn't open that. ${LOG_HINT}`;
    });
}

input.addEventListener("input", () => {
  window.clearTimeout(timer);
  timer = window.setTimeout(send, DEBOUNCE_MS);
});

input.addEventListener("keydown", (e) => {
  switch (e.key) {
    case "Enter":
      e.preventDefault();
      onEnter();
      break;
    case "Escape":
      e.preventDefault();
      window.jev.hide();
      break;
    case "Tab":
      e.preventDefault();
      state = moveFocus(state, e.shiftKey ? -1 : 1);
      render();
      break;
    case "ArrowDown":
    case "ArrowUp":
      e.preventDefault();
      state = state.focus < 0 ? moveFocus(state, 1) : cycle(state, e.key === "ArrowDown" ? 1 : -1);
      render();
      break;
    case "Backspace":
      if (!e.ctrlKey) break;
      // Spec §7: Ctrl+Backspace clears the whole request, not just the last word.
      e.preventDefault();
      input.value = "";
      window.clearTimeout(timer);
      send();
      break;
    case "Delete": {
      const chip = state.chips[state.focus];
      if (chip?.resolution.source !== "memory") break;
      e.preventDefault();
      window.jev
        .forget(chip.resolution.item)
        .then(send)
        .catch(() => {
          hintEl.textContent = `Couldn't forget that. ${LOG_HINT}`;
        });
      break;
    }
  }
});

window.jev.onShown(() => {
  window.clearTimeout(timer);
  input.value = "";
  state = reopened(state);
  render();
  input.focus();
});

render();
