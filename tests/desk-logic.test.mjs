import test from "node:test";
import assert from "node:assert/strict";
import { answered, stopShown, CAPTURE_RETRY_MS, captureDecision, cleanCode, fmtTimer, fpsFrom, isNewReminder, level, linkState, macHeard, NEW_PHONE_MS, newPhones, nextReminder, pickMime, rememberedNumber, reminderSaid, showReply } from "../src/components/desk/deskLogic.ts";

test("desktop waits at startup and resumes on the first connected poll", () => {
  assert.equal(captureDecision(false, null, false), "pause");
  assert.equal(captureDecision(true, null, false), "stream");
  assert.equal(captureDecision(true, 60_000, false), "stream");
});
test("desktop gives the phone 15 seconds to reconnect", () => {
  assert.equal(captureDecision(false, 14_999, false), "keep");
  assert.equal(captureDecision(false, 15_000, false), "pause");
});
test("unknown status and an owner stop leave capture alone", () => {
  assert.equal(captureDecision(null, 30_000, false), "keep");
  assert.equal(captureDecision(null, null, false), "keep");
  assert.equal(captureDecision(true, 0, true), "keep");
  assert.equal(captureDecision(false, 30_000, true), "keep");
});

test("a failed start is tried again after a pause, not on every poll and not never", () => {
  assert.equal(captureDecision(true, 0, false, 0), "keep");
  assert.equal(captureDecision(true, 0, false, CAPTURE_RETRY_MS - 1), "keep");
  assert.equal(captureDecision(true, 0, false, CAPTURE_RETRY_MS), "stream");
  assert.equal(captureDecision(true, 0, true, CAPTURE_RETRY_MS), "keep");
  assert.equal(captureDecision(false, 30_000, false, 0), "pause");
});

test("pairing code keeps only 6 digits", () => {
  assert.equal(cleanCode("123 456"), "123456");
  assert.equal(cleanCode("12a3-4567"), "123456");
  assert.equal(cleanCode(""), "");
  assert.equal(cleanCode(undefined), "");
});
test("recording timer", () => {
  assert.equal(fmtTimer(7400), "0:07");
  assert.equal(fmtTimer(61_000), "1:01");
  assert.equal(fmtTimer(-5), "0:00");
  assert.equal(fmtTimer(Number.NaN), "0:00");
});
test("fps counts frames in the last 2 s", () => {
  assert.equal(fpsFrom([0, 100, 1200, 1500, 1900, 2100], 2100), 2.5);
  assert.equal(fpsFrom([], 5000), 0);
});
test("link state: live on a fresh frame, offline when the Mac page is gone, else reconnecting", () => {
  assert.equal(linkState(null, 10_000, 12_000), "live");
  assert.equal(linkState({ hostOnline: false }, 1000, 12_000), "offline");
  assert.equal(linkState({ hostOnline: true }, 1000, 12_000), "reconnecting");
  assert.equal(linkState(null, 0, 12_000), "reconnecting");
});
test("Played on Mac only once our clip arrived and was played", () => {
  assert.equal(macHeard(100, { lastSayAt: 100, lastPlayedAt: 150 }), false, "lastSayAt has not moved: not our clip yet");
  assert.equal(macHeard(100, { lastSayAt: 200, lastPlayedAt: 150 }), false, "ours arrived, not played yet");
  assert.equal(macHeard(100, { lastSayAt: 200, lastPlayedAt: 260 }), true);
  assert.equal(macHeard(null, { lastSayAt: 200, lastPlayedAt: 200 }), true, "first clip of the session");
  assert.equal(macHeard(null, { lastSayAt: null, lastPlayedAt: null }), false);
  assert.equal(macHeard(null, null), false);
});
test("recording type: mp4 first, then webm/opus, none if nothing works", () => {
  assert.equal(pickMime(() => true), "audio/mp4");
  assert.equal(pickMime((t) => t.startsWith("audio/webm")), "audio/webm;codecs=opus");
  assert.equal(pickMime(() => false), undefined);
  assert.equal(pickMime(() => { throw new Error("old browser"); }), undefined);
});
test("level meter: silence is 0, loud is capped at 1", () => {
  assert.equal(level(new Uint8Array(64).fill(128)), 0);
  assert.equal(level(Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 255 : 0))), 1);
  assert.equal(level([]), 0);
});
test("silent WAV is a valid PCM header with zeroed samples", async () => {
  const { silentWav } = await import("../src/components/desk/deskLogic.ts");
  const w = silentWav(10, 8000);
  assert.equal(w.length, 44 + 20);
  assert.equal(String.fromCharCode(...w.slice(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...w.slice(8, 12)), "WAVE");
  assert.equal(new DataView(w.buffer).getUint32(24, true), 8000);
  assert.ok(w.slice(44).every((b) => b === 0));
});
test("only answers to our own clips are played", async () => {
  const { isOurReply } = await import("../src/components/desk/deskLogic.ts");
  assert.equal(isOurReply(3, new Set([3])), true);
  assert.equal(isOurReply(2, new Set([3])), false);
  assert.equal(isOurReply(null, new Set([3])), false);
});
test("reconnect backoff: 2 s, doubling, at most 30 s", async () => {
  const { nextBackoff } = await import("../src/components/desk/deskLogic.ts");
  const seen = [];
  let ms = 0;
  for (let i = 0; i < 7; i++) seen.push((ms = nextBackoff(ms)));
  assert.deepEqual(seen, [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});
test("refused pairing: a clear message per reason", async () => {
  const { refusedNotice } = await import("../src/components/desk/deskLogic.ts");
  assert.match(refusedNotice("removed"), /removed on your PC/);
  assert.match(refusedNotice("expired"), /90 days/);
  assert.match(refusedNotice(undefined), /pair again/);
});

test("the PC flags a phone paired in the last few minutes, and only those", () => {
  const now = 10_000_000;
  const phone = (name, pairedAt) => ({ id: name, name, pairedAt, lastSeenAt: now, online: true });
  const list = [phone("old", now - NEW_PHONE_MS), phone("just", now - 1000), phone("edge", now - NEW_PHONE_MS + 1)];
  assert.deepEqual(newPhones(list, now).map((d) => d.name), ["just", "edge"]);
  assert.deepEqual(newPhones([], now), []);
  assert.equal(NEW_PHONE_MS, 5 * 60 * 1000);
});

test("a reminder is shown once, also after a reload", () => {
  assert.equal(isNewReminder(10, 0), true);
  assert.equal(isNewReminder(10, 10), false);
  assert.equal(isNewReminder(9, 10), false);
  assert.equal(isNewReminder(undefined, 0), false);
});

test("a reminder has its own line: an open card and its words stay as they were", () => {
  const card = { kind: "confirm", title: "Restart the PC?", no: "no" };
  const open = showReply({ caption: null, card: null, reminder: null }, { id: 4, text: "Restart the PC now? Say confirm, or no", card });
  const after = showReply(open, { id: 5, text: "Reminder: something else", reminder: 10 });
  assert.equal(after.card, open.card);
  assert.equal(after.card.text, "Restart the PC now? Say confirm, or no");
  assert.equal(after.caption, open.caption);
  assert.equal(after.reminder.text, "Reminder: something else");
});

test("the reminder line goes with the answer to a newer command, but never while it is being said", () => {
  const empty = { caption: null, card: null, reminder: null };
  const arrived = showReply(empty, { id: 5, text: "Reminder: x", reminder: 10 }, 3);
  const said = { ...arrived, reminder: reminderSaid(arrived.reminder, 5) };
  // More from a command sent before the reminder leaves it alone.
  assert.equal(showReply(said, { id: 6, sayId: 3, text: "Still working on that." }).reminder.text, "Reminder: x");
  assert.equal(showReply(said, { id: 7, sayId: 4, text: "Opened Notepad" }).reminder, null);
  // While it is being said it stays, and goes once said.
  const meanwhile = showReply(arrived, { id: 7, sayId: 4, text: "Opened Notepad" });
  assert.equal(meanwhile.reminder.text, "Reminder: x");
  assert.equal(reminderSaid(meanwhile.reminder, 5), null);
  // The end of an earlier reminder's speech says nothing about this one.
  assert.equal(reminderSaid(arrived.reminder, 4), arrived.reminder);
});

test("the last posted reminder is remembered when storage is off", () => {
  const off = rememberedNumber("k", () => {
    throw new Error("off");
  });
  assert.equal(off.get(), 0);
  off.set(10);
  assert.equal(off.get(), 10);
  const kept = new Map([["k", "20"]]);
  const on = rememberedNumber("k", () => ({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) }));
  assert.equal(on.get(), 20);
  on.set(30);
  assert.equal(kept.get("k"), "30");
});

test("the PC page posts each kept reminder once, oldest first", () => {
  const kept = [{ text: "b", at: 20 }, { text: "a", at: 10 }];
  assert.equal(nextReminder(kept, 0).text, "a");
  assert.equal(nextReminder(kept, 10).text, "b");
  assert.equal(nextReminder(kept, 20), undefined);
});

test("the Stop button shows while a command runs or waits on a card without its own stop", () => {
  const open = { id: 5, open: true };
  const closed = { id: 5, open: false };
  const confirm = (no) => ({ kind: "confirm", title: "Go ahead?", no });
  assert.equal(stopShown(null, null), false);
  assert.equal(stopShown(open, null), true);
  assert.equal(stopShown(closed, null), false);
  assert.equal(stopShown(closed, { kind: "done" }), false);
  assert.equal(stopShown(closed, confirm("no")), true, "No only declines one step: the command still waits");
  assert.equal(stopShown(closed, confirm("stop")), false, "the card has its own stop");
  assert.equal(stopShown(open, confirm("stop")), false);
  assert.equal(stopShown(closed, { kind: "choices", choices: ["a", "b"] }), true);
});

test("a command is answered by its own last reply or a later clip's, not an earlier one's", () => {
  const open = { id: 5, open: true };
  assert.deepEqual(answered(open, 4), open);
  assert.deepEqual(answered(open, 5), { id: 5, open: false });
  assert.deepEqual(answered(open, 6), { id: 5, open: false });
  assert.equal(answered(null, 6), null);
});
