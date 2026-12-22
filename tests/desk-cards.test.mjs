import test from "node:test";
import assert from "node:assert/strict";
import { choicesQuestion, cleanCard, confirmTitle, doneLine, fitReplyText, isTapAnswer, jevReply, jevReplyText, MAX_REPLY_TEXT_BYTES, numberedChoices, replyBody, tapFits } from "../src/lib/desk/jev.ts";
import { tapOutcome } from "../src/components/desk/deskLogic.ts";

const ASK = "Close the window of the Store app “Calculator”. Say confirm, or no";

test("confirm question -> a card with a short title; the text stays the exact full line", () => {
  const r = jevReply({ heard: "close calculator", replies: [ASK], ok: true });
  assert.equal(r.text, ASK);
  assert.deepEqual(r.card, { kind: "confirm", title: "Close Calculator?", no: "no" });
});

test("\"it ran\" keeps its done card behind the note about the screen", () => {
  assert.deepEqual(jevReply({ replies: ["I looked at your screen. Done: Open “Calculator”"] }), { text: "I looked at your screen. Opened Calculator", card: { kind: "done" } });
});

test("confirm titles for jev's other confirm lines", () => {
  assert.equal(confirmTitle("Restart the PC now? Say confirm, or no"), "Restart the PC?");
  assert.equal(confirmTitle("Run this in PowerShell: dir? Say confirm, or no"), "Run this in PowerShell?");
  assert.equal(confirmTitle("Say confirm to click it, or stop"), "Click it?");
  assert.equal(confirmTitle("Press Delete in File Explorer: this deletes what is selected. Say confirm, or stop"), "Press Delete in File Explorer?");
  assert.equal(confirmTitle("Delete to the Recycle Bin: C:\\Users\\a\\Downloads\\setup.exe. Say confirm, or no"), "Delete to the Recycle Bin?");
  assert.equal(confirmTitle("Type “hello there” into “Notepad”. Say confirm, or no"), "Type this?");
  assert.ok(confirmTitle(`Open “${"x".repeat(200)}”. Say confirm, or no`).length <= 48);
});

test("a confirm that ends in 'or stop' is declined with 'stop'", () => {
  assert.deepEqual(jevReply({ replies: ["Say confirm to click it, or stop"] }).card, { kind: "confirm", title: "Click it?", no: "stop" });
});

test("only the question is sent when earlier replies came before it", () => {
  const r = jevReply({ replies: ["Done", ASK] });
  assert.equal(r.text, ASK);
  assert.equal(r.card?.kind, "confirm");
});

test("numbered choices -> tappable rows", () => {
  const open = "Which one? 1 Calculator, 2 Calculator Plus, 3 Graphing Calculator. Say a number";
  assert.deepEqual(numberedChoices(open), ["Calculator", "Calculator Plus", "Graphing Calculator"]);
  assert.deepEqual(jevReply({ replies: [open] }), { text: open, card: { kind: "choices", choices: ["Calculator", "Calculator Plus", "Graphing Calculator"] } });
  assert.equal(choicesQuestion(open), "Which one?");
  // the agent's follow-up questions (issue #27 formats)
  assert.deepEqual(numberedChoices("Jev asked: Which one? 1 Folder: projects, 2 Folder: investor-update"), ["Folder: projects", "Folder: investor-update"]);
  assert.deepEqual(numberedChoices("Which report? 1. C:\\r\\old.docx 2. C:\\r\\new.docx"), ["C:\\r\\old.docx", "C:\\r\\new.docx"]);
  assert.deepEqual(numberedChoices("1) a, 2) b"), ["a", "b"]);
  assert.equal(choicesQuestion("Which report did you mean? 1. a 2. b"), "Which report did you mean?");
  assert.equal(choicesQuestion("1) a, 2) b"), "Which one?");
});

test("not choices: counts in a sentence, a single item, numbers shown on screen", () => {
  assert.deepEqual(numberedChoices("I found 1 file and 2 folders."), []);
  assert.deepEqual(numberedChoices("Which one? 1 Calculator. Say a number"), []);
  assert.deepEqual(numberedChoices("Say a number"), []);
  assert.equal(jevReply({ replies: ["Say a number"] }).card, undefined);
  assert.equal(jevReply({ replies: ["C: has 120 GB free."] }).card, undefined);
});

test("done: 'Done' and 'Done: Open “Calculator”' become one clean line", () => {
  assert.deepEqual(jevReply({ heard: "open calculator", replies: ["Done", "Done: Open “Calculator”"], ok: true }), { text: "Opened Calculator", card: { kind: "done" } });
  assert.deepEqual(jevReply({ replies: ["Done: Open “Calculator” · Snap “Calculator” right"] }), { text: "Opened Calculator · Snapped Calculator right", card: { kind: "done" } });
  assert.deepEqual(jevReply({ replies: ["Done"] }), { text: "Done", card: { kind: "done" } });
  assert.equal(doneLine("Done: Frobnicate “x”"), null, "an unknown verb is left as jev said it");
  assert.deepEqual(jevReply({ replies: ["Done: Frobnicate “x”"] }), { text: "Done: Frobnicate “x”", card: { kind: "done" } });
  assert.equal(doneLine("Opened it"), null);
});

test("other replies are unchanged and get no card", () => {
  assert.deepEqual(jevReply({ heard: "open notepad", replies: ["Opening Notepad", "Done"], ok: true }), { text: "Opening Notepad Done" });
  assert.deepEqual(jevReply({ heard: "x", replies: [] }), { text: jevReplyText({ heard: "x", replies: [] }) });
  assert.deepEqual(jevReply(null), { text: "jev did not answer." });
  // a command's output leads; the bare "Done" before it is dropped
  assert.deepEqual(jevReply({ replies: ["Done", "2 tests failed · Done: Run “npm test” in PowerShell"] }), { text: "2 tests failed · Done: Run “npm test” in PowerShell" });
});

test("cards from untrusted JSON: only valid shapes survive", () => {
  assert.deepEqual(cleanCard({ kind: "confirm", title: "Close Calculator?", no: "no" }), { kind: "confirm", title: "Close Calculator?", no: "no" });
  assert.deepEqual(cleanCard({ kind: "done", extra: 1 }), { kind: "done" });
  assert.deepEqual(cleanCard({ kind: "choices", choices: ["a", "b"] }), { kind: "choices", choices: ["a", "b"] });
  assert.equal(cleanCard({ kind: "confirm", title: "x", no: "delete" }), undefined);
  assert.equal(cleanCard({ kind: "confirm", title: "", no: "no" }), undefined);
  assert.equal(cleanCard({ kind: "choices", choices: ["only one"] }), undefined);
  assert.equal(cleanCard({ kind: "choices", choices: ["a", 2] }), undefined);
  assert.equal(cleanCard({ kind: "choices", choices: Array.from({ length: 10 }, (_, i) => `c${i}`) }), undefined);
  assert.equal(cleanCard({ kind: "html", body: "<b>" }), undefined);
  assert.equal(cleanCard(null), undefined);
  assert.equal(cleanCard("confirm"), undefined);
  assert.ok(cleanCard({ kind: "confirm", title: "y".repeat(500), no: "no" }).title.length <= 48);
});

test("tap answers: only what a person could say to a card", () => {
  for (const ok of ["confirm", "no", "stop", "1", "9"]) assert.equal(isTapAnswer(ok), true, ok);
  for (const bad of ["Confirm", "yes", "0", "10", " no", "no ", "delete everything", "", null, 1]) assert.equal(isTapAnswer(bad), false, String(bad));
});

test("reply body: the card goes only with the whole text, inside 4 KB", () => {
  assert.deepEqual(replyBody(ASK, { kind: "confirm", title: "Close Calculator?", no: "no" }), { text: ASK, card: { kind: "confirm", title: "Close Calculator?", no: "no" } });
  const long = "é".repeat(5000);
  const cut = replyBody(long, { kind: "done" });
  assert.equal(cut.card, undefined, "a cut confirm line would not be the exact action");
  assert.ok(new TextEncoder().encode(JSON.stringify(cut)).length <= MAX_REPLY_TEXT_BYTES);
  assert.deepEqual(replyBody("hi"), { text: "hi" });
});

// Review round 1, item 2: a number inside a name must not shift the rows (a row would show one file, its number pick another).
test("a number inside a choice's name is not a break; an ambiguous list gets no buttons", () => {
  assert.deepEqual(numberedChoices("Which one? 1 Report 2 draft.docx, 2 Final.docx. Say a number"), ["Report 2 draft.docx", "Final.docx"]);
  assert.deepEqual(numberedChoices("Which one? 1 Tax 2024 v1, 2 Tax 2025. Say a number"), ["Tax 2024 v1", "Tax 2025"]);
  assert.deepEqual(numberedChoices("Which one? 1 Notes, 2 x, 2 y. Say a number"), [], "', 2 ' twice: can't tell which is the break");
  assert.equal(jevReply({ replies: ["Which one? 1 Notes, 2 x, 2 y. Say a number"] }).card, undefined, "plain text instead");
});

// Review round 1, item 1: the server only takes a tap that answers the card it names.
test("a tap must fit the card it names", () => {
  const confirm = { kind: "confirm", title: "Close Calculator?", no: "no" };
  assert.equal(tapFits(confirm, "confirm"), true);
  assert.equal(tapFits(confirm, "no"), true);
  assert.equal(tapFits(confirm, "stop"), false, "this confirm is declined with 'no'");
  assert.equal(tapFits(confirm, "1"), false);
  const choices = { kind: "choices", choices: ["a", "b", "c"] };
  assert.equal(tapFits(choices, "3"), true);
  assert.equal(tapFits(choices, "4"), false);
  assert.equal(tapFits(choices, "confirm"), false);
  assert.equal(tapFits({ kind: "done" }, "confirm"), false);
  assert.equal(tapFits(undefined, "confirm"), false);
});

// Review round 1, item 3: a failed send must not leave the card's buttons dead.
test("tap outcome: sent and stale lock the card; a failed send unlocks it", () => {
  assert.equal(tapOutcome(null), "sent");
  assert.equal(tapOutcome(409), "stale");
  assert.equal(tapOutcome(0), "retry", "no network");
  assert.equal(tapOutcome(500), "retry");
  assert.equal(tapOutcome(503), "retry");
});

// Andrei, 2026-12-02: "the messages you get back on your phone are really really long". The first two are the replies in
// the 2026-11-30 recording.
test("a command's reply is the answer alone: the confirm card already showed the exact command", () => {
  const said = "The test failed. It got 4 where it expected 5.";
  const command = "Run this command: Set-Location 'C:\\Users\\a\\OneDrive\\Documents\\demo-app';…";
  assert.deepEqual(jevReply({ replies: [`${said} · Done: ${command}`] }), { text: said });
  assert.deepEqual(jevReply({ replies: ["Done", `${said} · Done: ${command}`] }), { text: said });
  assert.deepEqual(jevReply({ replies: [`Done: ${command}`] }), { text: "Ran the command", card: { kind: "done" } });
});

test("whatever else ran beside a command is still said", () => {
  const reply = "1 of 2 failed. · Done: Bring “demo-app” to the front · Run this command: npm test";
  assert.deepEqual(jevReply({ replies: [reply] }), { text: "1 of 2 failed. · Brought demo-app to the front" });
  const unknown = "1 of 2 failed. · Done: Frobnicate “x” · Run this command: npm test";
  assert.deepEqual(jevReply({ replies: [unknown] }), { text: unknown }, "a record that can't be read is never cut");
});

test("done lines name the file or folder, not its whole path", () => {
  const done = (item) => jevReply({ replies: [`Done: ${item}`] }).text;
  assert.equal(done("Open C:\\Users\\a\\OneDrive\\Documents\\demo-app in “Visual Studio Code”"), "Opened demo-app in Visual Studio Code");
  assert.equal(done("Open C:\\My Files\\big report.docx in “Word”"), "Opened big report.docx in Word");
  assert.equal(done("Delete to the Recycle Bin: C:\\Users\\a\\Downloads\\setup.exe"), "Deleted to the Recycle Bin: setup.exe");
  assert.equal(done("Move C:\\Users\\a\\Downloads\\a.pdf to C:\\Users\\a\\Documents\\a.pdf"), "Moved a.pdf to Documents\\a.pdf", "where it went is kept");
  assert.equal(done("Copy C:\\x\\a.pdf to D:\\"), "Copied a.pdf to D:\\");
  assert.equal(done("Type “C:\\x\\a.pdf”"), "Typed C:\\x\\a.pdf", "typed words are repeated exactly");
  assert.equal(done("Open <profile>\\OneDrive\\Documents\\demo-app in “Visual Studio Code”"), "Opened demo-app in Visual Studio Code");
});

test("a confirm question keeps every word: the full command and the full path", () => {
  const ask = "Run this command: Set-Location 'C:\\Users\\a\\demo-app'; npm test. Say confirm, or no";
  assert.equal(jevReply({ replies: [ask] }).text, ask);
  const del = "Delete to the Recycle Bin: C:\\Users\\a\\Downloads\\setup.exe. Say confirm, or no";
  assert.equal(jevReply({ replies: [del] }).text, del);
});

test("a list too long for the reply route loses whole items and keeps its ending", () => {
  const items = Array.from({ length: 30 }, (_, i) => `${i + 1} ${"é".repeat(90)}`);
  const fit = fitReplyText(`Numbers: ${items.join(", ")}, and 5 more. Say a number`);
  assert.ok(new TextEncoder().encode(JSON.stringify({ text: fit })).length <= MAX_REPLY_TEXT_BYTES);
  assert.ok(fit.endsWith(`${"é".repeat(90)}, and more. Say a number`), fit.slice(-60));
  assert.ok(fit.startsWith("Numbers: 1 é"));
});
