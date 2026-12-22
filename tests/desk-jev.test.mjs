import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JEV_RATE, encodeWavPcm16, mixToMono } from "../src/lib/desk/wav.ts";
import { JEV_WORKING_TEXT, fitReplyText, jevFailureText, jevReplyText, jevStatusText, MAX_REPLY_TEXT_BYTES, replacesSpeech } from "../src/lib/desk/jev.ts";
import { confirmTitle } from "../src/lib/desk/jev.ts";
import { defaultBridgeFile, readBridge } from "../src/lib/desk/jevBridge.ts";

const ascii = (b, from, len) => String.fromCharCode(...b.slice(from, from + len));

test("WAV: RIFF header fields for 16 kHz mono PCM16", () => {
  const wav = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 1]));
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(JEV_RATE, 16000);
  assert.equal(wav.length, 44 + 4 * 2);
  assert.equal(ascii(wav, 0, 4), "RIFF");
  assert.equal(v.getUint32(4, true), 36 + 8);
  assert.equal(ascii(wav, 8, 8), "WAVEfmt ");
  assert.equal(v.getUint32(16, true), 16);
  assert.equal(v.getUint16(20, true), 1, "PCM");
  assert.equal(v.getUint16(22, true), 1, "mono");
  assert.equal(v.getUint32(24, true), 16000, "sample rate");
  assert.equal(v.getUint32(28, true), 32000, "byte rate");
  assert.equal(v.getUint16(32, true), 2, "block align");
  assert.equal(v.getUint16(34, true), 16, "bits");
  assert.equal(ascii(wav, 36, 4), "data");
  assert.equal(v.getUint32(40, true), 8);
});

test("WAV: samples are scaled and clipped to 16-bit", () => {
  const wav = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 1, -1, 3, -3, Number.NaN]));
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const s = (i) => v.getInt16(44 + i * 2, true);
  assert.equal(s(0), 0);
  assert.equal(s(1), 16384);
  assert.equal(s(2), -16384);
  assert.equal(s(3), 32767);
  assert.equal(s(4), -32768);
  assert.equal(s(5), 32767, "above +1 clips");
  assert.equal(s(6), -32768, "below -1 clips");
  assert.equal(s(7), 0, "NaN becomes silence");
});

test("WAV: the sample rate goes into the header, and the clip is capped at maxSeconds", () => {
  const wav = encodeWavPcm16(new Float32Array(48000), 8000, 2);
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(v.getUint32(24, true), 8000);
  assert.equal(v.getUint32(40, true), 8000 * 2 * 2, "2 s at 8 kHz = 16000 samples = 32000 bytes");
});

test("mixToMono averages channels", () => {
  const mono = mixToMono([new Float32Array([1, 0, -1]), new Float32Array([0, 1, -1])]);
  assert.deepEqual([...mono], [0.5, 0.5, -1]);
  assert.equal(mixToMono([]).length, 0);
});

test("reply text: replies joined, else what jev heard, else a plain notice", () => {
  assert.equal(jevReplyText({ heard: "open notepad", replies: ["Opening Notepad", "Done"], ok: true }), "Opening Notepad Done");
  assert.equal(jevReplyText({ heard: "open notepad", replies: [], ok: true }), 'I heard "open notepad"');
  assert.equal(jevReplyText({ heard: "", replies: [] }), "jev did not hear anything.");
  assert.equal(jevReplyText(null), "jev did not answer.");
  assert.equal(jevReplyText({ heard: 5, replies: [3, "x"] }), "x");
});

test("reply text is cut to fit the 4 KB JSON body", () => {
  const long = "\u00e9".repeat(5000);
  const fit = fitReplyText(long);
  assert.ok(new TextEncoder().encode(JSON.stringify({ text: fit })).length <= MAX_REPLY_TEXT_BYTES);
  assert.ok(fit.length > 100);
  assert.equal(fitReplyText("short"), "short");
});

test("bridge file: valid, missing, and junk", () => {
  const dir = mkdtempSync(join(tmpdir(), "jevbridge-"));
  try {
    const good = join(dir, "bridge.json");
    writeFileSync(good, JSON.stringify({ port: 47615, token: "abc" }));
    assert.deepEqual(readBridge(good), { port: 47615, token: "abc" });
    assert.equal(readBridge(join(dir, "nope.json")), null);
    const bad = join(dir, "bad.json");
    for (const body of ["not json", "{}", '{"port":0,"token":"x"}', '{"port":70000,"token":"x"}', '{"port":1,"token":""}', '{"port":"1","token":"x"}']) {
      writeFileSync(bad, body);
      assert.equal(readBridge(bad), null, body);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bridge file: JEV_BRIDGE_FILE wins, defaults per platform", () => {
  assert.equal(defaultBridgeFile({ JEV_BRIDGE_FILE: "/x/b.json" }, "win32", "C:\\Users\\a"), "/x/b.json");
  assert.match(defaultBridgeFile({ APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, "win32", "C:\\Users\\a"), /jev-launcher[\\/]bridge\.json$/);
  assert.match(defaultBridgeFile({}, "win32", "C:\\Users\\a"), /AppData[\\/]Roaming[\\/]jev-launcher[\\/]bridge\.json$/);
  assert.match(defaultBridgeFile({}, "linux", "/home/a"), /home[\\/]a[\\/]\.config[\\/]jev-launcher[\\/]bridge\.json$/);
  assert.match(defaultBridgeFile({ JEV_BRIDGE_FILE: "  " }, "linux", "/home/a"), /jev-launcher/);
});

test("the phone queues the result after Working on it for the same clip, and replaces speech for a newer clip", () => {
  assert.equal(JEV_WORKING_TEXT, "Working on it…");
  assert.equal(replacesSpeech(null, 4), true); // nothing spoken yet
  assert.equal(replacesSpeech(4, 4), false); // the result after Working on it: queue
  assert.equal(replacesSpeech(4, 5), true); // a newer clip: replace
  assert.equal(replacesSpeech(4, null), true); // unknown clip: replace
});

test("PC page: the Jev line says when the speech model is still coming, failed, or ready", () => {
  assert.equal(jevStatusText(null), "Jev: checking…");
  assert.equal(jevStatusText({ ok: false }), "Jev isn't running: it starts with the OpenNotch app");
  assert.equal(jevStatusText({ ok: true, speechReady: false }), "Jev: downloading its speech model (first start only)…");
  assert.equal(jevStatusText({ ok: true, speechReady: false, speechFailed: true }), "Jev: couldn't download its speech model. Check the internet connection and free disk space; it keeps trying.");
  assert.equal(jevStatusText({ ok: true, speechReady: true }), "Jev ready: it acts on phone commands only (this PC's mic stays off)");
  assert.equal(jevStatusText({ ok: true }), "Jev ready: it acts on phone commands only (this PC's mic stays off)");
});

test("phone: a 503 is already a whole sentence; any other failure keeps the prefix", () => {
  assert.equal(jevFailureText(503, "I'm still downloading my speech model."), "I'm still downloading my speech model.");
  assert.equal(jevFailureText(504, "jev took too long to answer."), "jev could not run that: jev took too long to answer.");
  assert.equal(jevFailureText(undefined, "boom"), "jev could not run that: boom");
});

test("the card of a click or key question shows the thing's name, never the app's", () => {
  assert.equal(confirmTitle("Click “Delete account” in Chrome. Say confirm to click it, or stop"), "Click Delete account?");
  assert.equal(confirmTitle("Click something with no name in the Store app “Pay now”. Say confirm to click it, or stop"), "Click it?");
  assert.equal(confirmTitle("Press Delete on “Re: invoice” in Outlook: this may delete it. Say confirm, or stop"), "Press Delete on Re: invoice?");
  assert.equal(confirmTitle("Press Enter on something with no readable name in the Store app “X”. Say confirm, or stop"), "Press Enter?");
});

test("a card's title is never written by the text the question carries", () => {
  const title = (q) => confirmTitle(`${q}. Say confirm, or no`);
  assert.equal(title("Run this command: Get-Date # “a safe cleanup”"), "Run this command?");
  assert.equal(title("Run this in PowerShell: rm x # “nothing”"), "Run this in PowerShell?");
  assert.equal(title("Delete to the Recycle Bin: C:\\x\\“harmless”.txt"), "Delete to the Recycle Bin?");
  assert.equal(title("Move C:\\x\\“a”.txt to C:\\y"), "Move this?");
  assert.equal(title("Open C:\\x\\“a”.txt in “Code”"), "Open this?");
  assert.equal(title("Press enter in Discord (“#general - “OK””): this sends what is typed"), "Press enter in Discord?");
  assert.equal(title("Close the window “Notepad”"), "Close Notepad?");
});

// Every kind of question jev can ask, as the phone gets it (paths scrubbed to <profile>), each carrying quoted words.
test("every kind of question has a fixed title, or names only the thing itself", () => {
  const P = "<profile>\\Documents\\“nothing”.txt";
  const table = [
    [`Run this command: Remove-Item ${P}. Say confirm, or no`, "Run this command?"],
    [`Run this in Windows Terminal: del ${P}? Say confirm, or no`, "Run this in Windows Terminal?"],
    ["Press Enter in PowerShell: it runs the whole line there, which I can't show. Say confirm, or no", "Press Enter in PowerShell?"],
    ["Press ctrl+v in PowerShell: it may paste, and a pasted line break runs at once. Say confirm, or no", "Press ctrl+v in PowerShell?"],
    ["Right-click in PowerShell: it may paste, and a pasted line break runs at once. Say confirm, or no", "Right-click in PowerShell?"],
    [`Delete to the Recycle Bin: ${P}. Say confirm, or no`, "Delete to the Recycle Bin?"],
    [`Move ${P} to <profile>\\x. Say confirm, or no`, "Move this?"],
    [`Copy ${P} to \\\\server\\share. Say confirm, or no`, "Copy this?"],
    [`Rename ${P} to “safe”. Say confirm, or no`, "Rename this?"],
    [`Zip 3 items into ${P}. Say confirm, or no`, "Zip these?"],
    [`Zip ${P}. Say confirm, or no`, "Zip this?"],
    [`Unzip ${P} into <profile>. Say confirm, or no`, "Unzip this?"],
    [`Read ${P}. Say confirm, or no`, "Read this?"],
    [`Open ${P} in “Code”. Say confirm, or no`, "Open this?"],
    ["Open “example.com/“safe””: the whole address goes to that site. Say confirm, or no", "Open this?"],
    ["Open Settings at “Display”. Say confirm, or no", "Open Settings?"],
    ["Open an email draft to a@b.c: “your tax file” (not sent). Say confirm, or no", "Open an email draft?"],
    ["Open a calendar event: “your tax file”, Friday 3pm: this text goes to Google Calendar's address, not saved. Say confirm, or no", "Open a calendar event?"],
    ["Type “all “good””. Say confirm, or no", "Type this?"],
    ["Put “nothing” on the clipboard: words you did not say. Say confirm, or no", "Change the clipboard?"],
    ["Search Google for “nothing”: these words go to Google. Say confirm, or no", "Search the web?"],
    ["Go to example.com: a site you did not name. Say confirm, or no", "Open a website?"],
    ["Add “a” to the note “b”. Say confirm, or no", "Save a note?"],
    ["Make a note: “a”. Say confirm, or no", "Save a note?"],
    [`Start “Claude Code” in ${P}: “just look”. It can change files there. Say confirm, or no`, "Start Claude Code?"],
    ["Restart the PC now? Say confirm, or no", "Restart the PC?"],
    ["Shut down the PC now? Say confirm, or no", "Shut down the PC?"],
    ["Put the PC to sleep now? Say confirm, or no", "Put the PC to sleep?"],
    ["Lock the PC. Say confirm, or no", "Lock the PC?"],
    ["Turn Wi-Fi off? Your phone will lose the connection to this PC. Say confirm, or no", "Turn Wi-Fi off?"],
    ["Press play/pause. Say confirm, or no", "Press play/pause?"],
    ["Press a media key. Say confirm, or no", "Press a media key?"],
    ["Press ctrl+s. Say confirm, or no", "Press ctrl+s?"],
    ["Press Delete with no window in front: it may delete what is selected. Say confirm, or stop", "Press Delete?"],
    ["Press Delete in the Store app “safe”: this may delete what is selected. Say confirm, or stop", "Press Delete?"],
    ["Press Enter on “Pay” in Chrome. Say confirm, or stop", "Press Enter on Pay?"],
    ["Click “Pay” in Chrome. Say confirm to click it, or stop", "Click Pay?"],
    ["Double-click “Pay” in Chrome. Say confirm, or no", "Double-click Pay?"],
    ["Close the window chrome (“Inbox”). Say confirm, or no", "Close Inbox?"],
    ["Close the window of the Store app “Calculator”. Say confirm, or no", "Close Calculator?"],
    ["Say confirm, or no · Click “Pay” in Chrome. Say confirm to click it, or stop", "Click Pay?"],
    [`Something new about ${P}. Say confirm, or no`, "Go ahead?"],
    ["“Safe” thing. Say confirm, or no", "Go ahead?"],
  ];
  for (const [question, title] of table) assert.equal(confirmTitle(question), title, question);
});
