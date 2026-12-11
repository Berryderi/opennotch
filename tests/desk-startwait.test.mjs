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
