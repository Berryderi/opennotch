import { contextBridge, ipcRenderer } from "electron";
import type { JevBridge, LaunchRequest } from "./core/types";

const bridge: JevBridge = {
  resolve: (id: number, text: string) => ipcRenderer.invoke("resolve", id, text),
  launch: (request: LaunchRequest) => ipcRenderer.invoke("launch", request),
  forget: (item: string) => ipcRenderer.invoke("forget", item),
  hide: () => ipcRenderer.send("hide"),
  onShown: (callback) => {
    ipcRenderer.on("shown", () => callback());
  },
};

contextBridge.exposeInMainWorld("jev", bridge);
