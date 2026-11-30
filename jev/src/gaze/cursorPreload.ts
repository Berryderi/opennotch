// The cursor overlay page's only way to main. Type-only imports: this runs as a sandboxed preload, which can require
// nothing but electron's renderer modules (the protocol's validators pull in node:fs).
import { contextBridge, ipcRenderer } from "electron";
import type { CursorBridge, CursorMainToPage, CursorPageToMain } from "../core/gaze/cursorProtocol";

function send<K extends keyof CursorPageToMain>(channel: K, payload: CursorPageToMain[K]): void {
  ipcRenderer.send(channel, payload);
}

function listen<K extends keyof CursorMainToPage>(channel: K, callback: (payload: CursorMainToPage[K]) => void): void {
  ipcRenderer.on(channel, (_event, payload: CursorMainToPage[K]) => callback(payload));
}

const bridge: CursorBridge = {
  ready: () => send("cursor:ready", {}),
  error: (payload) => send("cursor:error", payload),
  calibrated: (payload) => send("cursor:calibrated", payload),
  calibrateFailed: (payload) => send("cursor:calibrate-failed", payload),
  recentred: (payload) => send("cursor:recentred", payload),
  dot: (payload) => send("cursor:dot", payload),
  point: (payload) => send("cursor:point", payload),
  audio: (samples) => send("cursor:audio", samples),
  // src/gaze/overlay.ts logs these for every gaze window, on this one channel.
  blocked: (payload) => ipcRenderer.send("gaze:blocked", payload),
  onInit: (callback) => listen("cursor:init", callback),
  onCalibrate: (callback) => listen("cursor:calibrate", callback),
  onRecentre: (callback) => listen("cursor:recentre", callback),
  onDraw: (callback) => listen("cursor:draw", callback),
};

contextBridge.exposeInMainWorld("gazeCursor", bridge);
