import { contextBridge, ipcRenderer } from "electron";
import type { JevBridge, LaunchRequest } from "./core/types";

const bridge: JevBridge = {
  resolve: (id: number, text: string) => ipcRenderer.invoke("resolve", id, text),
  launch: (request: LaunchRequest) => ipcRenderer.invoke("launch", request),
  forget: (item: string, learnedWords: string[] = []) => ipcRenderer.invoke("forget", item, learnedWords),
  hide: () => ipcRenderer.send("hide"),
  onShown: (callback) => {
    ipcRenderer.on("shown", () => callback());
  },
  onHidden: (callback) => {
    ipcRenderer.on("hidden", () => callback());
  },
  voiceStatus: () => ipcRenderer.invoke("voice:status"),
  voiceDownload: () => ipcRenderer.invoke("voice:download"),
  onVoiceProgress: (callback) => {
    ipcRenderer.on("voice:progress", (_event, fraction: number) => callback(fraction));
  },
  voiceWarm: () => ipcRenderer.send("voice:warm"),
  transcribe: (samples: Float32Array) => ipcRenderer.invoke("voice:transcribe", samples),
};

contextBridge.exposeInMainWorld("jev", bridge);
