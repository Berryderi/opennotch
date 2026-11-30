// The only thing the PC page gets from the desktop app: its monitors (src/components/desk/desktopCapture.ts reads it).
// Sandboxed, context-isolated: no Node, no Electron objects reach the page.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pocketnotchDesktop", {
  screens: () => ipcRenderer.invoke("pocketnotch:screens"),
});
