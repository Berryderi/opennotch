// "Start with Windows" on the first start (security row 10). Runs the real desktop/main.cjs with a stand-in Electron:
// no window, no server, no real startup list. Settings are real files in a temporary folder.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const desktop = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "desktop");
const source = fs.readFileSync(path.join(desktop, "main.cjs"), "utf8");
const YES = 0;
const NO = 1;
const settle = () => new Promise((r) => setTimeout(r, 30));

/** Starts the app. `saved`: settings.json before it; `answer`: the button pressed (null: left open). */
async function start({ saved, answer = null, ownFolder = false, argv = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desk-startup-"));
  const userData = path.join(root, "opennotch");
  fs.mkdirSync(userData);
  const settings = path.join(userData, "settings.json");
  if (saved !== undefined) fs.writeFileSync(settings, JSON.stringify(saved));
  const seen = { loginItems: [], asked: [], windows: 0 };
  let hostKey = "";
  const paths = { appData: root, userData };
  class Window extends EventEmitter {
    constructor() {
      super();
      seen.windows++;
      this.webContents = { id: 1, on() {}, setWindowOpenHandler() {} };
    }
    loadURL() {
      queueMicrotask(() => this.emit("ready-to-show"));
      return Promise.resolve();
    }
    show() {}
    hide() {}
  }
  const electron = {
    app: {
      getPath: (name) => paths[name],
      setPath: (name, dir) => (paths[name] = dir),
      requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
      on() {},
      quit() {},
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
      showErrorBox: (title, text) => assert.fail(text),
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
        return Object.assign(new EventEmitter(), { kill() {} });
      },
    },
    "node:fs": { ...fs, existsSync: (file) => (file.endsWith("BUILD_ID") ? true : file.endsWith("engine.js") ? false : fs.existsSync(file)) },
    "./migrate.cjs": require("../desktop/migrate.cjs"),
  };
  const fetch = async (url, init = {}) => {
    if (!url.endsWith("/api/desk/config")) throw new Error("nothing is listening yet");
    return { json: async () => ({ proof: createHmac("sha256", hostKey).update(init.headers["x-opennotch-prove"]).digest("hex") }) };
  };
  const proc = { env: ownFolder ? { OPENNOTCH_USER_DATA: userData } : {}, argv: ["electron", ".", ...argv], execPath: "electron.exe", versions: { electron: "test" } };
  new Function("require", "__dirname", "process", "fetch", source)((id) => fakes[id] ?? require(id), desktop, proc, fetch);
  for (let i = 0; i < 50 && !seen.windows; i++) await settle();
  await settle();
  const read = () => (fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, "utf8")) : null);
  const turnedOn = () => seen.loginItems.filter((i) => i.openAtLogin);
  return { ...seen, read, turnedOn };
}

test("first start asks, and nothing starts with Windows until the answer is Yes", async () => {
  const app = await start();
  assert.equal(app.windows, 1, "the app is up while the question waits");
  assert.equal(app.asked.length, 1);
  const q = app.asked[0];
  assert.match(q.message, /when Windows starts\?$/);
  assert.deepEqual(q.buttons, ["Yes", "No"]);
  assert.equal(q.defaultId, NO, "Enter does not turn it on");
  assert.equal(q.cancelId, NO, "closing the question means No");
  assert.deepEqual(app.turnedOn(), []);
  assert.equal(app.read(), null, "unanswered: asked again next time");
});

test("Yes turns it on; No (or closing the question) leaves it off", async () => {
  const yes = await start({ answer: YES });
  assert.deepEqual(yes.read(), { startWithWindows: true });
  assert.deepEqual(yes.turnedOn().map((i) => i.name), ["OpenNotch"]);
  const no = await start({ answer: NO });
  assert.deepEqual(no.read(), { startWithWindows: false });
  assert.deepEqual(no.turnedOn(), []);
});

test("someone who already has it on is not asked and keeps it", async () => {
  for (const argv of [[], ["--hidden"]]) {
    const app = await start({ saved: { startWithWindows: true }, argv });
    assert.deepEqual(app.asked, []);
    assert.deepEqual(app.turnedOn().map((i) => i.name), ["OpenNotch"], "the startup entry is refreshed, as before");
    assert.deepEqual(app.read(), { startWithWindows: true });
  }
});

test("someone who turned it off is not asked, and the startup list is not touched", async () => {
  const app = await start({ saved: { startWithWindows: false } });
  assert.deepEqual(app.asked, []);
  assert.deepEqual(app.loginItems, []);
  assert.deepEqual(app.read(), { startWithWindows: false });
});

test("No from a second copy with its own settings folder never removes the real startup entry", async () => {
  const app = await start({ ownFolder: true, answer: NO });
  assert.deepEqual(app.read(), { startWithWindows: false });
  assert.deepEqual(app.loginItems, []);
});
