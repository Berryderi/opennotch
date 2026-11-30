// The home window's cloud brain section: shows what main sends (never the key, only whether one is saved) and sends
// Save, Remove and the switch. The key field is cleared as soon as Save is pressed. Text is set with textContent only.
import { CLOUD_LEAVES_TEXT, cloudView, parseCloudState, type CloudBridge } from "./cloudProtocol";

declare global {
  interface Window {
    jevCloud?: CloudBridge;
  }
}

const LOCAL_PRIVACY = "It runs on this PC, so nothing you say or see leaves it.";
const CLOUD_PRIVACY = "Claude is on for the agent's requests: see below for what is sent.";

export function setupCloud(): void {
  const bridge = window.jevCloud;
  const el = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
  const section = el("cloud");
  const toggle = el<HTMLInputElement>("cloud-switch");
  const note = el("cloud-switch-note");
  const form = el<HTMLFormElement>("cloud-form");
  const key = el<HTMLInputElement>("cloud-key");
  const save = el<HTMLButtonElement>("cloud-save");
  const remove = el<HTMLButtonElement>("cloud-remove");
  const status = el("cloud-status");
  const spend = el("cloud-spend");
  const leaves = el("cloud-leaves");
  const privacy = el("ai-privacy");
  if (!bridge || !section || !toggle || !note || !form || !key || !save || !remove || !status || !spend || !leaves) return;
  leaves.textContent = CLOUD_LEAVES_TEXT;

  bridge.onCloudState((raw) => {
    const state = parseCloudState(raw);
    if (!state) return;
    const view = cloudView(state);
    toggle.checked = view.switchOn;
    toggle.disabled = !view.switchEnabled;
    note.textContent = view.switchNote;
    save.disabled = !view.saveEnabled;
    key.disabled = !view.saveEnabled;
    remove.disabled = !view.removeEnabled;
    status.textContent = view.status;
    spend.textContent = view.spend;
    if (privacy) privacy.textContent = view.active ? CLOUD_PRIVACY : LOCAL_PRIVACY;
  });

  toggle.addEventListener("change", () => {
    toggle.disabled = true;
    bridge.setCloud({ enabled: toggle.checked });
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = key.value;
    // Cleared at once: the key does not stay in the page.
    key.value = "";
    if (value.trim() === "") return;
    save.disabled = true;
    bridge.saveKey({ key: value });
  });
  remove.addEventListener("click", () => {
    remove.disabled = true;
    bridge.removeKey();
  });
}
