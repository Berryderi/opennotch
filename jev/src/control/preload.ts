// Voice control's overlay page's only way to main. Type-only imports: this runs as a sandboxed preload, which can
// require nothing but electron's renderer modules.
import { contextBridge, ipcRenderer } from "electron";
import type { ControlBridge, ControlMainToPage, ControlPageToMain } from "../core/control/pageProtocol";

function send<K extends keyof ControlPageToMain>(channel: K, payload: ControlPageToMain[K]): void {
  ipcRenderer.send(channel, payload);
}

function listen<K extends keyof ControlMainToPage>(channel: K, callback: (payload: ControlMainToPage[K]) => void): void {
  ipcRenderer.on(channel, (_event, payload: ControlMainToPage[K]) => callback(payload));
}

const bridge: ControlBridge = {
  ready: () => send("control:ready", {}),
  error: (payload) => send("control:error", payload),
  audio: (samples) => send("control:audio", samples),
  onInit: (callback) => listen("control:init", callback),
  onDraw: (callback) => listen("control:draw", callback),
};

contextBridge.exposeInMainWorld("voiceControl", bridge);
