import type { JevBridge, Resolution, ResolveReply, VoiceStatus } from "../core/types";
import { Recorder } from "./recorder";
import { applyResult, cycle, initialState, markSent, moveFocus, reopened, submit, type Chip, type PopupState } from "./state";
import { appendSpoken, closed, enter, failed, heard, idleVoice, message, micErrorMessage, opened, press, progress, recognised, settle, typed, voiceHint, type Voice, type VoiceEffect } from "./voiceState";

declare global {
  interface Window {
    jev: JevBridge;
  }
}

/** Pause after the last keystroke before asking Jev for a preview. */
const DEBOUNCE_MS = 250;
const STATUS_WORDS: Record<Resolution["status"], string> = { green: "sure", amber: "unsure", none: "no match" };
const LOG_HINT = "Details are in the log (tray icon → Open logs folder).";
const WINDOWS = navigator.userAgent.includes("Windows");

const input = document.querySelector<HTMLInputElement>("#q")!;
const micEl = document.querySelector<HTMLButtonElement>("#mic")!;
const chipsEl = document.querySelector<HTMLUListElement>("#chips")!;
const hintEl = document.querySelector<HTMLParagraphElement>("#hint")!;

let state: PopupState = initialState();
let timer: number | undefined;
let budgetReached: ResolveReply["budgetReached"] = null;
let voice: Voice = idleVoice();
let recorder: Recorder | null = null;
let pressPending = false;
/** The bar just opened and is asking whether the model is there before listening. */
let autoStarting = false;
/** Counts hides, so a reply that arrives after the bar closed can tell. */
let hiddenCount = 0;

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
  if (resolution.learned?.length) li.append(span("tag", "learned"));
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
  const learned = state.chips[state.focus]?.resolution.learned;
  if (learned?.length) return `${learned.map((l) => `${l.word} → ${l.sites.join(", ")}`).join(" · ")} (learned) · Del forgets · ↑↓ change`;
  return "Enter open · Tab select · ↑↓ change · Del forget · Esc close";
}

function render(): void {
  chipsEl.replaceChildren(...state.chips.map((c, i) => chipElement(c, i === state.focus)));
  hintEl.textContent = voiceHint(voice) ?? hintText();
  const listening = voice.kind === "listening";
  micEl.classList.toggle("listening", listening);
  micEl.setAttribute("aria-pressed", String(listening));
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
      if (state.submitPending && state.shown === state.sent) openChips();
    })
    .catch(() => {
      hintEl.textContent = `Couldn't match that. Keep typing to try again. ${LOG_HINT}`;
    });
}

function openChips(): void {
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

/** Enter: open now, or once the words still being said or recognised are in the box. */
function onEnter(): void {
  apply(enter(voice));
}

/** Mic button or Ctrl+M. The model's status only matters when starting. */
function onMic(): void {
  // A second press while the first is still being answered would toggle straight back off; a press
  // while the bar is about to listen by itself would switch it off the moment it starts.
  if (pressPending || autoStarting) return;
  pressPending = true;
  // Capture before the await: if the bar hides meanwhile, this press must not open the microphone.
  const hiddenBefore = hiddenCount;
  const starting = voice.kind === "idle" || voice.kind === "message";
  (starting ? window.jev.voiceStatus() : Promise.resolve<VoiceStatus>("ready"))
    .then((status) => {
      if (hiddenCount !== hiddenBefore) return;
      apply(press(voice, status));
    })
    .catch(() => {
      voice = message(voice, `Voice isn't available. ${LOG_HINT}`);
      render();
    })
    .finally(() => {
      pressPending = false;
    });
}

function apply(step: { voice: Voice; effect: VoiceEffect }): void {
  voice = step.voice;
  render();
  switch (step.effect) {
    case "start":
      startListening(voice.attempt);
      break;
    case "stop":
      void stopListening(voice.attempt);
      break;
    case "cancel":
      recorder?.cancel();
      recorder = null;
      break;
    case "download":
      downloadModel();
      break;
    case "open":
      openChips();
      break;
    case "none":
      break;
  }
}

function startListening(attempt: number): void {
  window.jev.voiceWarm();
  const rec = new Recorder((samples) => onPhrase(attempt, samples));
  recorder = rec;
  rec.start().catch((err: unknown) => {
    rec.cancel();
    if (voice.kind !== "listening" || voice.attempt !== attempt) return;
    recorder = null;
    voice = message(voice, micErrorMessage(err instanceof DOMException ? err.name : "", WINDOWS));
    render();
  });
}

/** Mic off by Ctrl+M or Enter: the phrase in progress is still recognised. */
async function stopListening(attempt: number): Promise<void> {
  const rec = recorder;
  recorder = null;
  const last = rec ? await rec.stop() : null;
  if (last) onPhrase(attempt, last);
  // The await may outlive this attempt (bar hidden), which settle checks.
  finish(settle(voice, attempt));
}

/** A phrase ended at a pause (or as the mic went off): its words go into the box, in the order spoken. */
function onPhrase(attempt: number, samples: Float32Array): void {
  const next = heard(voice, attempt);
  if (!next) return;
  voice = next;
  render();
  // The worker recognises one phrase at a time in the order sent, so replies arrive in speaking order.
  window.jev.transcribe(samples).then(
    (text) => {
      const done = recognised(voice, attempt);
      if (!done) return;
      if (text) {
        input.value = appendSpoken(input.value, text);
        input.focus();
        window.clearTimeout(timer);
        send();
      }
      finish(done);
    },
    () => {
      const done = failed(voice, attempt, `Couldn't turn that into text. ${LOG_HINT}`);
      if (!done) return;
      recorder?.cancel();
      recorder = null;
      finish(done);
    },
  );
}

function finish(done: { voice: Voice; open: boolean }): void {
  voice = done.voice;
  render();
  if (done.open) openChips();
}

function downloadModel(): void {
  window.jev.voiceDownload().then(
    () => {
      voice = message(voice, "Voice is ready. Ctrl+M to talk.");
      render();
    },
    () => {
      voice = message(voice, `Voice model download failed. Check the internet connection, then Ctrl+M to try again. ${LOG_HINT}`);
      render();
    },
  );
}

window.jev.onVoiceProgress((fraction) => {
  // The bar may have been reopened mid-download, so the end is also taken from progress.
  voice = fraction >= 1 && voice.kind === "downloading" ? message(voice, "Voice is ready. Ctrl+M to talk.") : progress(voice, fraction);
  render();
});

// Keep the cursor in the text box when the mic is clicked.
micEl.addEventListener("mousedown", (e) => e.preventDefault());
micEl.addEventListener("click", onMic);

input.addEventListener("input", () => {
  // Only keys fire this; words from speech are set in code, so they do not switch the mic off.
  apply(typed(voice));
  window.clearTimeout(timer);
  timer = window.setTimeout(send, DEBOUNCE_MS);
});

input.addEventListener("keydown", (e) => {
  // The physical M key, so Ctrl+M works on any keyboard layout; held keys repeat, and must not toggle.
  if (e.code === "KeyM" && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
    e.preventDefault();
    if (!e.repeat) onMic();
    return;
  }
  switch (e.key) {
    case "Enter":
      e.preventDefault();
      onEnter();
      break;
    case "Escape":
      e.preventDefault();
      // One press closes the bar, even while listening; hiding stops the microphone.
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
      const learned = chip?.resolution.learned?.map((l) => l.word) ?? [];
      if (!chip || (chip.resolution.source !== "memory" && learned.length === 0)) break;
      e.preventDefault();
      window.jev
        .forget(chip.resolution.item, learned)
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
  const hiddenBefore = hiddenCount;
  autoStarting = true;
  window.jev
    .voiceStatus()
    .then((status) => {
      // Closed again, typing started, or a Ctrl+M from before the bar opened switched the mic on.
      if (hiddenCount !== hiddenBefore || input.value || voice.kind === "listening" || voice.kind === "recognising") return;
      apply(opened(voice, status));
    })
    .catch(() => {
      voice = message(voice, `Voice isn't available. ${LOG_HINT}`);
      render();
    })
    .finally(() => {
      autoStarting = false;
    });
});

// Hidden by blur or Esc: the microphone goes off and the phrase in progress is thrown away.
window.jev.onHidden(() => {
  hiddenCount++;
  recorder?.cancel();
  recorder = null;
  voice = closed(voice);
  render();
});

render();
