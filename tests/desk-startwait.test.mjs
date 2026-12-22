// How long the app waits for its own server (live bug 2026-12-11: "didn't start in time" on a busy PC while the server
// was up). Runs the real desktop/main.cjs with a stand-in Electron and a fake clock (tests/helpers/main-harness.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers/main-harness.mjs";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const hostPage = (app) => app.loaded.filter((l) => l.url.includes("/desk/host"));

test("a server that takes 90 s to answer is waited for", async () => {
  const app = await startApp({ clock: true, serverAnswersAt: 90 * SECOND });
  assert.deepEqual(app.errors, []);
  assert.equal(app.quit, 0);
  assert.equal(hostPage(app).length, 1, "the PC page loads once the server proves itself");
  assert.ok(app.fakeNow() >= 90 * SECOND);
});

test("while it waits, the window says OpenNotch is starting; the PC page only loads after the proof", async () => {
  const app = await startApp({ clock: true, serverAnswersAt: 20 * SECOND });
  assert.match(decodeURIComponent(app.loaded[0].url), /^data:text\/html.*Starting OpenNotch/s);
  assert.equal(app.loaded.length, 2);
  assert.ok(hostPage(app)[0].at >= 20 * SECOND, "not before the server answered");
});

test("a failed server spawn closes the window and quits once even if exit follows", async () => {
  const app = await startApp({ clock: true, serverAnswersAt: Infinity, spawnError: new Error("spawn EACCES"), exitAt: 0 });
  assert.match(app.log(), /spawn EACCES/);
  assert.equal(app.errors.length, 1);
  assert.match(app.errors[0].text, /server didn't start/);
  assert.equal(app.errors[0].destroyedBefore, 1);
  assert.equal(app.quit, 1);
  assert.deepEqual(hostPage(app), []);
});

test("a server that exits during the wait is reported at once, not after the wait", async () => {
  const app = await startApp({ clock: true, serverAnswersAt: Infinity, exitAt: 5 * SECOND });
  assert.equal(app.errors.length, 1);
  assert.match(app.errors[0].text, /server stopped/);
  assert.ok(app.errors[0].at < 10 * SECOND, `reported at ${app.errors[0].at} ms`);
  assert.ok(app.quit >= 1);
  assert.deepEqual(hostPage(app), []);
});

test("a server that never answers is given up on after 5 minutes", async () => {
  const app = await startApp({ clock: true, serverAnswersAt: Infinity });
  assert.equal(app.errors.length, 1);
  assert.match(app.errors[0].text, /didn't start in time/);
  assert.ok(app.errors[0].at >= 5 * MINUTE && app.errors[0].at < 5 * MINUTE + 10 * SECOND, `gave up at ${app.errors[0].at} ms`);
  assert.ok(app.quit >= 1);
});

test("a program on the port that answers with another key is never accepted, however long it takes", async () => {
  const app = await startApp({ clock: true, proof: "wrong" });
  assert.deepEqual(hostPage(app), [], "the PC page (where the Claude key is pasted) never loads from it");
  assert.equal(app.errors.length, 1);
  assert.match(app.errors[0].text, /didn't start in time/);
});

test("the tray is there while the server is still starting, not only after (closing the Starting window must not leave nothing visible)", async () => {
  const app = await startApp({ clock: true, serverAnswersAt: 20 * SECOND });
  assert.equal(app.trayAtFirstPoll, 1, "a tray icon existed before the first wait for the server");
  assert.equal(app.trays.length, 1);
  assert.equal(app.trays[0].at, 0);
});

test("Quit from the tray during the wait ends the server child and the app, with no error box", async () => {
  const app = await startApp({ clock: true, serverAnswersAt: Infinity, quitFromTrayAt: 10 * SECOND });
  assert.equal(app.killed, 1, "the server child was stopped");
  assert.deepEqual(app.errors, []);
  assert.deepEqual(hostPage(app), []);
  assert.ok(app.quit >= 1);
  assert.ok(app.fakeNow() < 20 * SECOND, `stopped waiting at ${app.fakeNow()} ms, not after 5 minutes`);
});

test("when the port is taken, the Starting window is gone before the error box, and there is no tray", async () => {
  const app = await startApp({ portTaken: true });
  assert.equal(app.errors.length, 1);
  assert.match(app.errors[0].text, /Port \d+ is used/);
  assert.equal(app.destroyed, 1);
  assert.equal(app.trays.length, 0);
  assert.ok(app.quit >= 1);
});

test("when the app isn't built, the Starting window is gone before the error box, and there is no tray", async () => {
  const app = await startApp({ built: false });
  assert.equal(app.errors.length, 1);
  assert.match(app.errors[0].text, /isn't built/);
  assert.equal(app.destroyed, 1);
  assert.equal(app.trays.length, 0);
});

test("the 5-minute give-up box doesn't appear over the Starting window", async () => {
  const app = await startApp({ clock: true, serverAnswersAt: Infinity });
  assert.match(app.errors[0].text, /didn't start in time/);
  assert.equal(app.errors[0].destroyedBefore, 1, "the Starting window was closed before the box");
});
