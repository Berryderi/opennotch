// "Start with Windows" on the first start (security row 10). Runs the real desktop/main.cjs with a stand-in Electron
// (tests/helpers/main-harness.mjs): no window, no server, no real startup list.
import test from "node:test";
import assert from "node:assert/strict";
import { startApp as start } from "./helpers/main-harness.mjs";

const YES = 0;
const NO = 1;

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

test("the window's timers keep running in the tray: its status poll is what starts the screen capture", async () => {
  const app = await start({ saved: { startWithWindows: false } });
  assert.equal(app.windowOptions.webPreferences.backgroundThrottling, false);
});
