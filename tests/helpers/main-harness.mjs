// Runs the real desktop/main.cjs with a stand-in Electron: no window, no server, no real startup list. Settings are real
// files in a temporary folder. Optional fake clock, so a start that takes minutes runs in milliseconds.
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const desktop = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "desktop");
const source = fs.readFileSync(path.join(desktop, "main.cjs"), "utf8");
export const settle = () => new Promise((r) => setTimeout(r, 30));

/**
 * Starts the app. `saved`: settings.json before it; `answer`: the first-start button pressed (null: left open).
 * `serverAnswersAt`: fake-clock ms after which the server answers the proof (Infinity: never); `proof`: "ok" or "wrong".
 * `exitAt`: fake-clock ms at which the server child exits. `clock`: use the fake clock (needed for the two above).
 */
export async function startApp({ saved, answer = null, ownFolder = false, argv = [], clock = false, serverAnswersAt = 0, proof = "ok", exitAt = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desk-main-"));
  const userData = path.join(root, "opennotch");
  fs.mkdirSync(userData);
  const settings = path.join(userData, "settings.json");
  if (saved !== undefined) fs.writeFileSync(settings, JSON.stringify(saved));
  const seen = { loginItems: [], asked: [], windows: 0, loaded: [], errors: [], quit: 0 };
  let hostKey = "";
  let fake = 0; // fake clock, ms since start
  let child = null;
  const exits = [];
  const paths = { appData: root, userData };
  class Window extends EventEmitter {
    constructor() {
      super();
      seen.windows++;
      this.webContents = { id: 1, on() {}, setWindowOpenHandler() {} };
    }
    loadURL(url) {
      seen.loaded.push({ url, at: fake });
      queueMicrotask(() => this.emit("ready-to-show"));
      return Promise.resolve();
    }
    show() {}
    isVisible() {
      return true;
    }
    hide() {}
    destroy() {}
  }
  const electron = {
    app: {
      getPath: (name) => paths[name],
      setPath: (name, dir) => (paths[name] = dir),
      requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
      on() {},
      quit() {
        seen.quit++;
      },
      getVersion: () => "test",
      setLoginItemSettings: (item) => seen.loginItems.push(item),
      getLoginItemSettings: () => ({ openAtLogin: false }),
    },
    BrowserWindow: Window,
    Tray: class {
      setToolTip() {}
      setContextMenu() {}
      on() {}
    },
    Menu: { buildFromTemplate: (t) => t },
    nativeImage: { createFromBitmap: () => ({}) },
    dialog: {
      showErrorBox: (title, text) => seen.errors.push({ text, at: fake }),
      showMessageBox: (...args) => {
        seen.asked.push(args.at(-1));
        return answer === null ? new Promise(() => {}) : Promise.resolve({ response: answer });
      },
    },
    ipcMain: { handle() {} },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeSendHeaders() {} } } },
    desktopCapturer: {},
    screen: {},
    shell: {},
  };
  const fakes = {
    electron,
    "node:child_process": {
      spawn: (cmd, args, options) => {
        hostKey = options.env.OPENNOTCH_HOST_KEY;
        child = Object.assign(new EventEmitter(), { kill() {} });
        return child;
      },
    },
    "node:fs": { ...fs, existsSync: (file) => (file.endsWith("BUILD_ID") ? true : file.endsWith("engine.js") ? false : fs.existsSync(file)) },
    "./migrate.cjs": require("../../desktop/migrate.cjs"),
  };
  const fetch = async (url, init = {}) => {
    if (!url.endsWith("/api/desk/config") || !child || fake < serverAnswersAt) throw new Error("nothing is listening yet");
    const key = proof === "ok" ? hostKey : "not the app's key";
    return { json: async () => ({ proof: createHmac("sha256", key).update(init.headers["x-opennotch-prove"]).digest("hex") }) };
  };
  const realSetTimeout = setTimeout;
  const baseTime = Date.now();
  // Fake clock: a timer fires at once and moves the clock by its delay, so waiting costs nothing.
  const timers = clock
    ? {
        setTimeout: (fn, ms) => {
          fake += ms;
          if (exitAt !== null && fake >= exitAt && child && !exits.length) exits.push(realSetTimeout(() => child.emit("exit", 1), 0));
          return realSetTimeout(fn, 0);
        },
        Date: class extends Date {
          static now() {
            return baseTime + fake;
          }
        },
      }
    : { setTimeout, Date };
  const proc = { env: ownFolder ? { OPENNOTCH_USER_DATA: userData } : {}, argv: ["electron", ".", ...argv], execPath: "electron.exe", versions: { electron: "test" } };
  new Function("require", "__dirname", "process", "fetch", "setTimeout", "Date", source)((id) => fakes[id] ?? require(id), desktop, proc, fetch, timers.setTimeout, timers.Date);
  for (let i = 0; i < 600 && !(seen.windows && seen.loaded.some((l) => l.url.includes("/desk/host"))) && !seen.errors.length && !seen.quit; i++) await settle();
  await settle();
  const read = () => (fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, "utf8")) : null);
  const turnedOn = () => seen.loginItems.filter((i) => i.openAtLogin);
  return { ...seen, read, turnedOn, fakeNow: () => fake };
}
