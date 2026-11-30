import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UserFolders } from "../src/core/agent/actPaths";
import { describeCall, workingText } from "../src/core/agent/describe";
import { routeTools } from "../src/core/agent/router";
import { toolByName } from "../src/core/agent/tools";
import { MAX_NOTE_CHARS, noteFileName } from "../src/core/agent/notes";
import { moreSetup, tryCall } from "./agentMoreSetup";

// Jev's file tools take only full Windows paths (C:\...) into the Windows user folders, and these tests make junctions
// and Zone.Identifier marks: the ones that touch those folders on disk run on Windows only (the Windows run before each merge covers them).
const notWindows = process.platform !== "win32";

const OUT = path.join(__dirname, "..", "out");
let base = "";
let folders: UserFolders;
/** 2026-11-25 22:41 local time. */
const AT = new Date(2026, 10, 25, 22, 41, 7);

beforeEach(() => {
  mkdirSync(OUT, { recursive: true });
  base = mkdtempSync(path.join(OUT, "agent-notes-"));
  const make = (name: string) => {
    const p = path.join(base, name);
    mkdirSync(p, { recursive: true });
    return p;
  };
  folders = { desktop: make("Desktop"), documents: make("Documents"), downloads: make("Downloads"), pictures: make("Pictures"), music: make("Music"), videos: make("Videos") };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const notes = () => moreSetup({ folders: () => folders, now: () => AT });
const notesDir = () => path.join(folders.documents, "Notes");

describe("noteFileName: a safe .txt name from the owner's words", () => {
  it("keeps letters, digits, spaces, hyphens and apostrophes; one .txt", () => {
    expect(noteFileName("Shopping list")).toEqual({ ok: true, name: "Shopping list.txt" });
    expect(noteFileName("ideas.txt")).toEqual({ ok: true, name: "ideas.txt" });
    expect(noteFileName("mom's birthday - gifts")).toEqual({ ok: true, name: "mom's birthday - gifts.txt" });
    expect(noteFileName("  café   plans  ")).toEqual({ ok: true, name: "café plans.txt" });
  });

  it("takes out path parts, dots and anything Windows refuses", () => {
    expect(noteFileName("..\\..\\Windows\\system32")).toEqual({ ok: true, name: "Windows system32.txt" });
    expect(noteFileName("a/b:c*d?e\"f<g>h|i")).toEqual({ ok: true, name: "a b c d e f g h i.txt" });
    expect(noteFileName("notes.txt.exe")).toEqual({ ok: true, name: "notes txt exe.txt" });
  });

  it("refuses a name with nothing left, or a device name", () => {
    expect(noteFileName("...").ok).toBe(false);
    expect(noteFileName("CON").ok).toBe(false);
    expect(noteFileName("nul.txt").ok).toBe(false);
  });

  it("cuts a long name at a word", () => {
    const got = noteFileName("one two three four five six seven eight nine ten eleven twelve thirteen fourteen");
    expect(got.ok && got.name.length).toBeLessThanOrEqual(64);
    expect(got).toMatchObject({ ok: true, name: expect.stringMatching(/^one two .* [a-z]+\.txt$/) });
  });
});

describe("write_note (undoable)", () => {
  it("is an undoable tool with fixed words, offered for notes", () => {
    expect(toolByName("write_note")?.risk).toBe("undoable");
    expect(describeCall({ name: "write_note", args: { text: "buy milk", title: "shopping" } })).toBe("Add “buy milk” to the note “shopping”");
    expect(describeCall({ name: "write_note", args: { text: "buy milk" } })).toBe("Make a note: “buy milk”");
    expect(workingText("write_note")).toBe("Writing the note…");
    for (const say of ["make a note: buy milk", "jot down call mom", "add eggs to my shopping notes"]) expect(routeTools(say), say).toContain("write_note");
  });

  it("needs note, jot or write down in the request", async () => {
    const call = { name: "write_note", args: { text: "x" } };
    for (const say of ["make a note: x", "jot this down: x", "write down x", "add x to my notes"]) expect(await tryCall(say, call), say).toMatchObject({ ran: 1 });
    for (const say of ["summarize this page", "remember the milk"]) expect(await tryCall(say, call), say).toMatchObject({ ran: 0, invalid: 1 });
  });

  it.skipIf(notWindows)("makes Documents\\Notes and the file, with a dated line", async () => {
    const { run } = notes();
    expect(await run("write_note", { text: "buy milk", title: "shopping" })).toEqual({ ok: true, text: "Made the note Documents\\Notes\\shopping.txt." });
    expect(readFileSync(path.join(notesDir(), "shopping.txt"), "utf8")).toBe("2026-11-25 22:41  buy milk\r\n");
  });

  it.skipIf(notWindows)("appends to an existing note and never truncates it", async () => {
    mkdirSync(notesDir());
    writeFileSync(path.join(notesDir(), "shopping.txt"), "older line\r\n");
    const { run } = notes();
    expect(await run("write_note", { text: "eggs", title: "Shopping" })).toEqual({ ok: true, text: "Added the note to Documents\\Notes\\Shopping.txt." });
    expect(readFileSync(path.join(notesDir(), "shopping.txt"), "utf8")).toBe("older line\r\n2026-11-25 22:41  eggs\r\n");
  });

  it.skipIf(notWindows)("with no title, names the file from the note's first words", async () => {
    const { run } = notes();
    await run("write_note", { text: "call the dentist about friday" });
    expect(readdirSync(notesDir())).toEqual(["call the dentist about friday.txt"]);
  });

  it.skipIf(notWindows)("keeps line breaks as Windows line breaks and refuses other control characters", async () => {
    const { run } = notes();
    await run("write_note", { text: "milk\neggs", title: "list" });
    expect(readFileSync(path.join(notesDir(), "list.txt"), "utf8")).toBe("2026-11-25 22:41  milk\r\neggs\r\n");
    expect((await run("write_note", { text: "a\u0007b", title: "list" })).ok).toBe(false);
    expect((await run("write_note", { text: "x".repeat(MAX_NOTE_CHARS + 1), title: "list" })).ok).toBe(false);
  });

  it.skipIf(notWindows)("refuses when the note is a folder, a link, or Notes is a link; writes nothing through it", async () => {
    mkdirSync(notesDir());
    mkdirSync(path.join(notesDir(), "list.txt"));
    const { run } = notes();
    expect(await run("write_note", { text: "x", title: "list" })).toEqual({ ok: false, reason: "Documents\\Notes\\list.txt is a folder, not a note." });
    mkdirSync(path.join(base, "elsewhere"));
    symlinkSync(path.join(base, "elsewhere"), path.join(notesDir(), "linked.txt"), "junction");
    expect(await run("write_note", { text: "x", title: "linked" })).toEqual({ ok: false, reason: "The path goes through a link or junction: links are not followed." });
    rmSync(notesDir(), { recursive: true });
    symlinkSync(path.join(base, "elsewhere"), notesDir(), "junction");
    expect(await run("write_note", { text: "x", title: "list" })).toEqual({ ok: false, reason: "The path goes through a link or junction: links are not followed." });
    expect(readdirSync(path.join(base, "elsewhere"))).toEqual([]);
  });

  it.skipIf(notWindows)("never logs the note, its name or the path", async () => {
    const { run, logged } = notes();
    await run("write_note", { text: "secret plans", title: "private" });
    expect(JSON.stringify(logged)).not.toMatch(/secret|private|Notes|agent-notes/);
    expect(existsSync(path.join(notesDir(), "private.txt"))).toBe(true);
  });
});
