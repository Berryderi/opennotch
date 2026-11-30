import test from "node:test";
import assert from "node:assert/strict";
import { clipFate, goesQuiet, MIC_WARM_MS, micAllowed, micKeeper, MIN_CLIP_MS, startOrRelease } from "../src/components/desk/deskLogic.ts";

// A fake getUserMedia: counts calls, hands out streams whose tracks remember being stopped.
function fakeMic() {
  const streams = [];
  const open = async () => {
    const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
    const s = { tracks, getTracks: () => tracks };
    streams.push(s);
    return s;
  };
  return { open, streams, live: () => streams.filter((s) => s.tracks.some((t) => !t.stopped)).length };
}
// A fake timer the test fires by hand.
function fakeTimers() {
  const due = [];
  return {
    schedule: (fn, ms) => { const h = { fn, ms }; due.push(h); return h; },
    cancel: (h) => { const i = due.indexOf(h); if (i >= 0) due.splice(i, 1); },
    due,
    fire: () => due.splice(0).forEach((h) => h.fn()),
  };
}

test("tracks are stopped after a recording (once the short warm period ends)", async () => {
  const mic = fakeMic();
  const timers = fakeTimers();
  const keeper = micKeeper(mic.open, timers);
  const s = await keeper.get();
  assert.equal(mic.live(), 1, "mic on while holding");
  keeper.done();
  assert.equal(timers.due.length, 1);
  assert.equal(timers.due[0].ms, MIC_WARM_MS, "warm period is the named constant");
  assert.ok(MIC_WARM_MS <= 5_000, "a few seconds, never longer");
  timers.fire();
  assert.ok(s.tracks.every((t) => t.stopped), "every track stopped");
  assert.equal(keeper.stream, null);
  await keeper.get();
  assert.equal(mic.streams.length, 2, "the next press gets a new stream");
});

test("with no warm period the tracks stop right after the recording", async () => {
  const mic = fakeMic();
  const keeper = micKeeper(mic.open, { warmMs: 0 });
  await keeper.get();
  keeper.done();
  assert.equal(mic.live(), 0);
});

test("a press inside the warm period reuses the open stream and keeps it on", async () => {
  const mic = fakeMic();
  const timers = fakeTimers();
  const keeper = micKeeper(mic.open, timers);
  const a = await keeper.get();
  keeper.done();
  const b = await keeper.get();
  assert.equal(a, b);
  assert.equal(timers.due.length, 0, "the pending close is cancelled");
  assert.equal(mic.streams.length, 1);
});

test("a hidden page turns the mic off at once", async () => {
  assert.equal(goesQuiet("visibilitychange", "hidden"), true);
  assert.equal(goesQuiet("pagehide", "visible"), true);
  assert.equal(goesQuiet("visibilitychange", "visible"), false);
  const mic = fakeMic();
  const timers = fakeTimers();
  const keeper = micKeeper(mic.open, timers);
  await keeper.get();
  keeper.done(); // inside the warm period
  // The page's listener does exactly this: goesQuiet() decides, then quiet() calls keeper.off() (DeskPhone useTalk).
  for (const [type, vis] of [["visibilitychange", "visible"], ["visibilitychange", "hidden"]]) if (goesQuiet(type, vis)) keeper.off();
  assert.equal(mic.live(), 0, "stopped without waiting for the warm period");
  assert.equal(timers.due.length, 0);
});

test("a stream that arrives after the page went hidden is closed, not used", async () => {
  let release;
  const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
  const keeper = micKeeper(() => new Promise((r) => (release = () => r({ getTracks: () => tracks }))));
  const got = keeper.get();
  keeper.off();
  release();
  assert.equal(await got, null);
  assert.ok(tracks[0].stopped);
  assert.equal(keeper.stream, null);
});

test("switch off: no getUserMedia call, and an open mic is closed", async () => {
  const mic = fakeMic();
  const keeper = micKeeper(mic.open, fakeTimers());
  await keeper.get();
  keeper.setEnabled(false);
  assert.equal(mic.live(), 0);
  assert.equal(await keeper.get(), null);
  assert.equal(mic.streams.length, 1, "no second getUserMedia while off");
  keeper.setEnabled(true);
  assert.ok(await keeper.get());
  assert.equal(mic.streams.length, 2);
});

test("the mic switch is on unless the phone saved off", () => {
  assert.equal(micAllowed(null), true);
  assert.equal(micAllowed("on"), true);
  assert.equal(micAllowed("off"), false);
  assert.equal(micAllowed(undefined), true);
});

// Review round 1, item 1: the button was let go (recorder stopping, onstop queued), then the page hid / mic went off
// before onstop ran. The clip must be dropped, whichever of the three signals the page saw.
test("a clip whose stop is handled after the page hid or the mic went off is dropped, never sent", () => {
  const ms = MIN_CLIP_MS + 1000;
  assert.equal(clipFate({ discarded: false, hidden: false, micOn: true, ms }), "send");
  assert.equal(clipFate({ discarded: true, hidden: false, micOn: true, ms }), "drop", "quiet() ran while the stop was pending");
  assert.equal(clipFate({ discarded: false, hidden: true, micOn: true, ms }), "drop", "page hidden when onstop runs");
  assert.equal(clipFate({ discarded: false, hidden: false, micOn: false, ms }), "drop", "mic switched off before onstop ran");
  assert.equal(clipFate({ discarded: false, hidden: false, micOn: true, ms: MIN_CLIP_MS - 1 }), "short");
  assert.equal(clipFate({ discarded: true, hidden: false, micOn: true, ms: 10 }), "drop", "a dropped clip shows no 'hold longer' error");
});

// Review round 1, item 2: a press reuses a warm stream (its close timer is cancelled), then the recorder fails.
test("a recorder that fails to start closes the mic at once (no live track left behind)", async () => {
  const mic = fakeMic();
  const timers = fakeTimers();
  const keeper = micKeeper(mic.open, timers);
  await keeper.get();
  keeper.done(); // warm
  await keeper.get(); // the next press: close timer cancelled
  assert.equal(timers.due.length, 0);
  const ok = startOrRelease(keeper, () => { throw new Error("NotSupportedError"); });
  assert.equal(ok, false);
  assert.equal(mic.live(), 0, "every track stopped");
  assert.equal(keeper.stream, null);
  assert.equal(startOrRelease(keeper, () => {}), true, "a recorder that starts keeps the mic");
});
