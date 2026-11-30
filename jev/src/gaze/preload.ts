// The overlay page's only way to main. Type-only imports: this runs as a sandboxed preload, which can
// require nothing but electron's renderer modules (protocol.ts's validators pull in node:fs).
import { contextBridge, ipcRenderer } from "electron";
import type { GazeBridge, MainToPage, PageToMain } from "../core/gaze/protocol";

function send<K extends keyof PageToMain>(channel: K, payload: PageToMain[K]): void {
  ipcRenderer.send(channel, payload);
}

function listen<K extends keyof MainToPage>(channel: K, callback: (payload: MainToPage[K]) => void): void {
  ipcRenderer.on(channel, (_event, payload: MainToPage[K]) => callback(payload));
}

const bridge: GazeBridge = {
  ready: () => send("gaze:ready", {}),
  error: (payload) => send("gaze:error", payload),
  calibrated: (payload) => send("gaze:calibrated", payload),
  calibrateFailed: (payload) => send("gaze:calibrate-failed", payload),
  recentred: (payload) => send("gaze:recentred", payload),
  highlight: (payload) => send("gaze:highlight", payload),
  audio: (samples) => send("gaze:audio", samples),
  blocked: (payload) => send("gaze:blocked", payload),
  aimResult: (payload) => send("gaze:aim-result", payload),
  aimCommand: (payload) => send("gaze:aim-command", payload),
  onInit: (callback) => listen("gaze:init", callback),
  onIcons: (callback) => listen("gaze:icons", callback),
  onCalibrate: (callback) => listen("gaze:calibrate", () => callback()),
  onRecentre: (callback) => listen("gaze:recentre", () => callback()),
  onPill: (callback) => listen("gaze:pill", callback),
};

contextBridge.exposeInMainWorld("gaze", bridge);
