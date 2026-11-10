// The aim test window's only way to main. Type-only imports: a sandboxed preload.
import { contextBridge, ipcRenderer } from "electron";
import type { AimBridge, AimMainToPage } from "../core/gaze/aim2";

const bridge: AimBridge = {
  ready: () => ipcRenderer.send("aim:ready", {}),
  key: (payload) => ipcRenderer.send("aim:key", payload),
  clicked: (payload) => ipcRenderer.send("aim:clicked", payload),
  onShow: (callback) => ipcRenderer.on("aim:show", (_event, payload: AimMainToPage["aim:show"]) => callback(payload)),
};

contextBridge.exposeInMainWorld("gazeAim", bridge);
