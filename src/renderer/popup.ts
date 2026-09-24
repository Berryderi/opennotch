import type { JevBridge, Resolution, ResolveReply, VoiceStatus } from "../core/types";
import { MAX_LISTEN_MS, SAMPLE_RATE } from "../core/voice";
import { Recorder } from "./recorder";
import { applyResult, cycle, initialState, markSent, moveFocus, reopened, submit, type Chip, type PopupState } from "./state";
import { appendSpoken, escape, idleVoice, message, micErrorMessage, press, progress, recognised, voiceHint, type Voice } from "./voiceState";

declare global {
  interface Window {
    jev: JevBridge;
  }
}

/** Pause after the last keystroke before asking Jev for a preview. */
const DEBOUNCE_MS = 250;
const STATUS_WORDS: Record<Resolution["status"], string> = { green: "sure", amber: "unsure", none: "no match" };
const LOG_HINT = "Details are in the log (tray icon → Open logs folder).";
/** Shorter than this is a slip of the key, not speech. */
const MIN_SPEECH_SECONDS = 0.3;
const TICK_MS = 1000;
const NOTHING_HEARD = "Didn't catch anything. Try again.";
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
let tick: number | undefined;
let listenCap: number | undefined;
let pressPending = false;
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
  hintEl.textContent = voiceHint(voice, Date.now()) ?? hintText();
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

function stopVoiceTimers(): void {
  window.clearInterval(tick);
  window.clearTimeout(listenCap);
}

/** Mic button or Ctrl+M. The model's status only matters when starting. */
function onMic(): void {
  // A second press while the first is still being answered would toggle straight back off.
  if (pressPending) return;
  pressPending = true;
  // Capture before the await: if the bar hides meanwhile, this press must not open the microphone.
  const hiddenBefore = hiddenCount;
  const starting = voice.kind === "idle" || voice.kind === "message";
  (starting ? window.jev.voiceStatus() : Promise.resolve<VoiceStatus>("ready"))
    .then((status) => {
      if (hiddenCount !== hiddenBefore) return;
      const { voice: next, effect } = press(voice, status, Date.now());
      voice = next;
      render();
      if (effect === "start") startListening(next.attempt);
      else if (effect === "stop") void stopListening(next.attempt);
      else if (effect === "download") downloadModel();
    })
    .catch(() => {
      voice = message(voice, `Voice isn't available. ${LOG_HINT}`);
      render();
    })
    .finally(() => {
      pressPending = false;
    });
}

function startListening(attempt: number): void {
  window.jev.voiceWarm();
  const rec = new Recorder();
  recorder = rec;
  const stillListening = () => voice.kind === "listening" && voice.attempt === attempt;
  rec.start().then(
    () => {
      if (!stillListening()) return;
      tick = window.setInterval(render, TICK_MS);
      listenCap = window.setTimeout(() => {
        if (stillListening()) onMic();
      }, MAX_LISTEN_MS);
    },
    (err: unknown) => {
      rec.cancel();
      if (!stillListening()) return;
      recorder = null;
      voice = message(voice, micErrorMessage(err instanceof DOMException ? err.name : "", WINDOWS));
      render();
    },
  );
}

async function stopListening(attempt: number): Promise<void> {
  stopVoiceTimers();
  const rec = recorder;
  recorder = null;
  const samples = rec ? await rec.stop() : new Float32Array();
  // Every await below may outlive this attempt (Esc, bar hidden, a new press): check before using its result.
  if (!recognised(voice, attempt)) return;
  if (samples.length < SAMPLE_RATE * MIN_SPEECH_SECONDS) {
    voice = message(voice, NOTHING_HEARD);
    render();
    return;
  }
  let text: string;
  try {
    text = await window.jev.transcribe(samples);
  } catch {
    if (!recognised(voice, attempt)) return;
    voice = message(voice, `Couldn't turn that into text. ${LOG_HINT}`);
    render();
    return;
  }
  const next = recognised(voice, attempt);
  if (!next) return;
  voice = text ? next : message(next, NOTHING_HEARD);
  if (text) {
    input.value = appendSpoken(input.value, text);
    input.focus();
    window.clearTimeout(timer);
    send();
  }
  render();
}

function cancelVoice(): boolean {
  const { voice: next, cancelled } = escape(voice);
  if (!cancelled) return false;
  stopVoiceTimers();
  recorder?.cancel();
  recorder = null;
  voice = next;
  render();
  return true;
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
  if (voice.kind === "message" || voice.kind === "needsModel") voice = idleVoice();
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
      // Esc stops voice first; with nothing to stop it closes the bar.
      if (!cancelVoice()) window.jev.hide();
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
  // A download carries on while the bar is closed; any other voice state starts fresh.
  if (voice.kind !== "downloading") voice = { kind: "idle", attempt: voice.attempt };
  render();
  input.focus();
});

// Hidden by blur or Esc: a recording in progress is thrown away.
window.jev.onHidden(() => {
  hiddenCount++;
  cancelVoice();
});

render();
