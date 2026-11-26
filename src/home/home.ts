// The home window's page: shows what main sends and turns clicks into messages. No logic that decides anything lives
// here; main re-validates every message. Text is set with textContent only.
import { setupCloud } from "./cloud";
import { formatHotkey, statusRows, type HomeBridge, type HomeSection, type HomeState, type StatusRow } from "../core/control/homeProtocol";

declare global {
  interface Window {
    jevHome?: HomeBridge;
  }
}

/** A control stays locked after a click until main's next state arrives, but never longer than this. */
const PENDING_RELEASE_MS = 2000;
const MODE_NAMES = { voice: "Voice control", head: "Head pointer" } as const;

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

const bridge = window.jevHome;
const radios = [...document.querySelectorAll<HTMLInputElement>('input[name="mode"]')];
const toggleButton = $<HTMLButtonElement>("toggle");
const powerState = $("power-state");
const hotkeyEl = $("hotkey");
const chooseHint = $("choose-hint");
const platformNote = $("platform");
const statusList = $<HTMLUListElement>("status");
const aiSwitch = $<HTMLInputElement>("ai-switch");
const helpSection = $("help");
const headOnly = [...document.querySelectorAll<HTMLElement>("[data-head-only]")];

interface RowView {
  li: HTMLLIElement;
  label: HTMLSpanElement;
  text: HTMLSpanElement;
  button: HTMLButtonElement;
}
const rowViews = new Map<StatusRow["id"], RowView>();
const pending = new Map<HTMLElement, number>();

function lock(el: HTMLButtonElement | HTMLInputElement): void {
  el.disabled = true;
  window.clearTimeout(pending.get(el));
  pending.set(
    el,
    window.setTimeout(() => {
      pending.delete(el);
      if (lastState) render(lastState);
    }, PENDING_RELEASE_MS),
  );
}

function unlockAll(): void {
  for (const timer of pending.values()) window.clearTimeout(timer);
  pending.clear();
}

let lastState: HomeState | null = null;

/** Built once per row and updated in place, so a state push never drops the keyboard focus from a button. */
function rowView(id: StatusRow["id"]): RowView {
  const existing = rowViews.get(id);
  if (existing) return existing;
  const li = document.createElement("li");
  const mark = document.createElement("span");
  mark.className = "mark";
  mark.setAttribute("aria-hidden", "true");
  const body = document.createElement("span");
  const label = document.createElement("span");
  label.className = "status-label";
  const text = document.createElement("span");
  text.className = "status-text";
  body.append(label, document.createElement("br"), text);
  const button = document.createElement("button");
  button.type = "button";
  li.append(mark, body, button);
  li.className = "status-row";
  statusList.append(li);
  const view = { li, label, text, button };
  rowViews.set(id, view);
  return view;
}

function renderRow(row: StatusRow): void {
  const view = rowView(row.id);
  view.li.className = `status-row ${row.tone}`;
  view.label.textContent = row.label;
  view.text.textContent = row.text;
  if (row.action) {
    view.button.hidden = false;
    view.button.textContent = row.action.label;
    view.button.dataset.action = row.action.id;
    if (!pending.has(view.button)) view.button.disabled = false;
  } else {
    view.button.hidden = true;
    delete view.button.dataset.action;
  }
}

function render(state: HomeState): void {
  lastState = state;
  document.body.dataset.mode = state.mode;
  for (const el of headOnly) el.hidden = state.mode !== "head";

  for (const radio of radios) radio.checked = state.chosen && radio.value === state.mode;
  chooseHint.hidden = state.chosen;
  platformNote.hidden = state.platformSupported;

  hotkeyEl.textContent = formatHotkey(state.hotkey);
  powerState.textContent = `${MODE_NAMES[state.mode]} is ${state.on ? "on" : "off"}.`;
  toggleButton.textContent = state.on ? "Turn off" : "Turn on";
  toggleButton.disabled = !state.platformSupported || pending.has(toggleButton);

  for (const row of statusRows(state)) renderRow(row);

  aiSwitch.checked = state.ai.enabled;
  aiSwitch.disabled = pending.has(aiSwitch);
}

function showSection(section: HomeSection): void {
  if (section !== "help") return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  helpSection.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  // Moves the screen reader and the keyboard to the list too.
  helpSection.focus({ preventScroll: true });
}

function showLoadError(): void {
  $("load-error").hidden = false;
  powerState.textContent = "Not connected.";
  for (const radio of radios) radio.disabled = true;
}

if (!bridge) {
  showLoadError();
} else {
  powerState.textContent = "Loading…";

  bridge.onState((state) => {
    unlockAll();
    render(state);
  });
  bridge.onSection(showSection);

  for (const radio of radios) {
    radio.addEventListener("change", () => {
      if (radio.checked && (radio.value === "voice" || radio.value === "head")) bridge.setMode({ mode: radio.value });
    });
  }

  toggleButton.addEventListener("click", () => {
    lock(toggleButton);
    bridge.toggle();
  });

  aiSwitch.addEventListener("change", () => {
    lock(aiSwitch);
    bridge.setAi({ enabled: aiSwitch.checked });
  });

  // One listener for the buttons inside status rows; the action comes from the row's own data.
  statusList.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest("button");
    if (!button || !(button instanceof HTMLButtonElement)) return;
    if (button.dataset.action === "download-speech") {
      lock(button);
      bridge.downloadSpeech();
    } else if (button.dataset.action === "open-settings") {
      bridge.openSettings();
    }
  });

  if (location.hash === "#help") showSection("help");
  setupCloud();
}
