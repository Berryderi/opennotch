// The home window's only way to main: one function per message, nothing on an arbitrary channel.
// Type-only imports: a sandboxed preload cannot load other files.
import { contextBridge, ipcRenderer } from "electron";
import type { HomeBridge, HomeMainToPage } from "../core/control/homeProtocol";
import type { CloudBridge, CloudMainToPage } from "./cloudProtocol";

const bridge: HomeBridge = {
  setMode: (payload) => ipcRenderer.send("home:set-mode", payload),
  setAi: (payload) => ipcRenderer.send("home:set-ai", payload),
  toggle: () => ipcRenderer.send("home:toggle", {}),
  downloadSpeech: () => ipcRenderer.send("home:download-speech", {}),
  openSettings: () => ipcRenderer.send("home:open-settings", {}),
  onState: (callback) => {
    ipcRenderer.on("home:state", (_event, state: HomeMainToPage["home:state"]) => callback(state));
  },
  onSection: (callback) => {
    ipcRenderer.on("home:section", (_event, payload: HomeMainToPage["home:section"]) => callback(payload.section));
  },
};

contextBridge.exposeInMainWorld("jevHome", bridge);

// The cloud brain section: the key goes to main on Save; nothing ever brings it back.
const cloud: CloudBridge = {
  setCloud: (payload) => ipcRenderer.send("home:cloud-set", payload),
  saveKey: (payload) => ipcRenderer.send("home:cloud-key-save", payload),
  removeKey: () => ipcRenderer.send("home:cloud-key-remove", {}),
  onCloudState: (callback) => {
    ipcRenderer.on("home:cloud-state", (_event, state: CloudMainToPage["home:cloud-state"]) => callback(state));
  },
};
contextBridge.exposeInMainWorld("jevCloud", cloud);
