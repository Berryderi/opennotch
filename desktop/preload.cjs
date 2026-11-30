// What the PC page gets from the desktop app: its monitors (src/components/desk/desktopCapture.ts reads it), and saving
// the Claude key for Jev (the page learns only whether one is saved, never the key).
// Sandboxed, context-isolated: no Node, no Electron objects reach the page.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pocketnotchDesktop", {
  screens: () => ipcRenderer.invoke("pocketnotch:screens"),
  claudeKey: (action, pasted) => ipcRenderer.invoke("pocketnotch:claude-key", action, pasted),
});
