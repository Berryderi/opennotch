import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UserFolders } from "../src/core/agent/actPaths";
import { describeCall, workingText } from "../src/core/agent/describe";
import { keptType, newName } from "../src/core/agent/fileNames";
import { isFileRequest, routeTools } from "../src/core/agent/router";
import { toolByName } from "../src/core/agent/tools";
import { moreSetup, tryCall, NO_RADIO_OR_MEDIA } from "./agentMoreSetup";

// Jev's file tools take only full Windows paths (C:\...) into the Windows user folders, and these tests make junctions
// and Zone.Identifier marks: the ones that touch those folders on disk run on Windows only (the Windows run before each merge covers them).
const notWindows = process.platform !== "win32";

const OUT = path.join(__dirname, "..", "out");
let base = "";
let folders: UserFolders;
let docs = "";

beforeEach(() => {
  mkdirSync(OUT, { recursive: true });
  base = mkdtempSync(path.join(OUT, "agent-files-"));
  const make = (name: string) => {
    const p = path.join(base, name);
    mkdirSync(p, { recursive: true });
    return p;
  };
  docs = make("Documents");
  folders = { desktop: make("Desktop"), documents: docs, downloads: make("Downloads"), pictures: make("Pictures"), music: make("Music"), videos: make("Videos") };
  writeFileSync(path.join(docs, "essay.docx"), "the essay");
  writeFileSync(path.join(docs, "list.txt"), "a list");
  mkdirSync(path.join(docs, "School"));
  mkdirSync(path.join(base, "elsewhere"));
  writeFileSync(path.join(base, "elsewhere", "secret.txt"), "outside");
  symlinkSync(path.join(base, "elsewhere"), path.join(docs, "Linked"), "junction");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** The helper's move, for real on disk: never replaces anything, like MoveFileEx without the replace flag. */
function files(over: Parameters<typeof moreSetup>[0] = {}) {
  const moves: [string, string][] = [];
  const setup = moreSetup({
    folders: () => folders,
    helper: { ...NO_RADIO_OR_MEDIA, windows: async () => [],
      media: async () => ({ ok: true }), power: async () => ({ ok: true }),
      move: async (from, to) => {
        moves.push([from, to]);
        if (existsSync(to) && from.toLowerCase() !== to.toLowerCase()) return { ok: false, reason: "exists" };
        renameSync(from, to);
        return { ok: true };
      },
    },
    ...over,
  });
  return { ...setup, moves };
}
const inDocs = (...parts: string[]) => path.join(docs, ...parts);

describe("names: a plain new name that keeps the file's type", () => {
  it("newName: one part, actPaths' rules, and the type kept (added when left out)", () => {
    expect(newName("essay.docx", "final essay", false)).toEqual({ ok: true, name: "final essay.docx" });
    expect(newName("essay.docx", "final.DOCX", false)).toEqual({ ok: true, name: "final.DOCX" });
    expect(newName("School", "Old school", true)).toEqual({ ok: true, name: "Old school" });
    for (const bad of ["..\\x.docx", "a/b.docx", "CON", "nul.docx", "x.docx.", "", "  ", "x:y.docx", "PROGRA~1.docx"]) {
      expect(newName("essay.docx", bad, false).ok, bad).toBe(false);
    }
  });

  it("refuses another type: a .txt can't become a .bat (move_file, with its confirm, can)", () => {
    expect(newName("list.txt", "list.bat", false)).toEqual({ ok: false, reason: "That would change the file's type from .txt to .bat: give a name only (move_file can change the type, with a confirm)." });
    expect(keptType("essay.docx", "copy.exe").ok).toBe(false);
    expect(keptType("essay.docx", "copy")).toEqual({ ok: true, name: "copy.docx" });
  });
});

describe("copy_file (undoable)", () => {
  it("is undoable, worded, needs copy or duplicate, and is a file request", async () => {
    expect(toolByName("copy_file")?.risk).toBe("undoable");
    expect(describeCall({ name: "copy_file", args: { path: "C:\\a\\x.txt", to: "C:\\b" } })).toBe("Copy C:\\a\\x.txt to C:\\b");
    expect(workingText("copy_file")).toBe("Copying a file…");
    expect(routeTools("copy my essay to the desktop")).toContain("copy_file");
    expect(isFileRequest("copy my essay file to the desktop")).toBe(true);
    const call = { name: "copy_file", args: { path: "x", to: "y" } };
    expect(await tryCall("copy my essay to the desktop", call)).toMatchObject({ ran: 1 });
    expect(await tryCall("duplicate the list", call)).toMatchObject({ ran: 1 });
    expect(await tryCall("summarize my essay", call)).toMatchObject({ ran: 0, invalid: 1 });
  });

  // Eval 2026-11-29 (m-shot-school): a relative path is refused, naming the full path it most likely means.
  it.skipIf(notWindows)("refuses a path without its drive, naming the full path inside the user's folders, and copies nothing", async () => {
    const { run } = files();
    expect(await run("copy_file", { path: inDocs("essay.docx"), to: "school\\essay.docx" })).toEqual({ ok: false, reason: `"school\\essay.docx" is not a full path. Inside your folders that is ${inDocs("School", "essay.docx")}: call again with that full path.` });
    expect(await run("copy_file", { path: "essay.docx", to: folders.desktop })).toMatchObject({ ok: false, reason: expect.stringMatching(/^Give the full path/) });
    expect(readdirSync(inDocs("School"))).toEqual([]);
    expect(readdirSync(folders.desktop)).toEqual([]);
  });

  it.skipIf(notWindows)("copies a file to a new path, or into a folder under its own name", async () => {
    const { run } = files();
    expect(await run("copy_file", { path: inDocs("essay.docx"), to: inDocs("essay backup.docx") })).toEqual({ ok: true, text: `Copied ${inDocs("essay.docx")} to ${inDocs("essay backup.docx")}.` });
    expect(await run("copy_file", { path: inDocs("essay.docx"), to: folders.desktop })).toEqual({ ok: true, text: `Copied ${inDocs("essay.docx")} to ${path.join(folders.desktop, "essay.docx")}.` });
    expect(readFileSync(path.join(folders.desktop, "essay.docx"), "utf8")).toBe("the essay");
    expect(readFileSync(inDocs("essay.docx"), "utf8")).toBe("the essay");
  });

  it.skipIf(notWindows)("keeps a downloaded file's Mark of the Web on the copy, so Windows still warns before running it", async () => {
    const mark = "[ZoneTransfer]\r\nZoneId=3\r\n";
    writeFileSync(inDocs("setup.exe"), "MZ");
    writeFileSync(`${inDocs("setup.exe")}:Zone.Identifier`, mark);
    const { run } = files();
    expect(await run("copy_file", { path: inDocs("setup.exe"), to: folders.desktop })).toMatchObject({ ok: true });
    expect(readFileSync(`${path.join(folders.desktop, "setup.exe")}:Zone.Identifier`, "utf8")).toBe(mark);
  });

  it.skipIf(notWindows)("never overwrites", async () => {
    const { run } = files();
    expect(await run("copy_file", { path: inDocs("essay.docx"), to: inDocs("list.docx") })).toMatchObject({ ok: true });
    writeFileSync(inDocs("list.docx"), "keep me");
    expect(await run("copy_file", { path: inDocs("essay.docx"), to: inDocs("list.docx") })).toEqual({ ok: false, reason: "Something with that name is already there: nothing is ever replaced." });
    expect(await run("copy_file", { path: inDocs("essay.docx"), to: docs })).toEqual({ ok: false, reason: "Something with that name is already there: nothing is ever replaced." });
    expect(readFileSync(inDocs("list.docx"), "utf8")).toBe("keep me");
  });

  it.skipIf(notWindows)("stays inside the user's folders, follows no link, copies files only, keeps the type", async () => {
    const { run } = files();
    expect((await run("copy_file", { path: path.join(base, "elsewhere", "secret.txt"), to: inDocs("s.txt") })).ok).toBe(false);
    expect(await run("copy_file", { path: inDocs("Linked", "secret.txt"), to: inDocs("s.txt") })).toEqual({ ok: false, reason: "The path goes through a link or junction: links are not followed." });
    expect((await run("copy_file", { path: inDocs("list.txt"), to: path.join(base, "list.txt") })).ok).toBe(false);
    expect((await run("copy_file", { path: inDocs("list.txt"), to: inDocs("Linked", "list.txt") })).ok).toBe(false);
    expect(await run("copy_file", { path: inDocs("School"), to: folders.desktop })).toEqual({ ok: false, reason: "copy_file copies one file: that is a folder." });
    expect((await run("copy_file", { path: inDocs("list.txt"), to: inDocs("list.bat") })).ok).toBe(false);
    expect(readdirSync(path.join(base, "elsewhere"))).toEqual(["secret.txt"]);
    expect(existsSync(inDocs("list.bat"))).toBe(false);
  });

  it.skipIf(notWindows)("never replaces a file that appears between the check and the copy", async () => {
    // fileSize runs last, just before the copy: the file appears there, as another app could make it.
    const { run } = files({ fileSize: async () => (writeFileSync(inDocs("late.docx"), "made meanwhile"), 10) });
    expect(await run("copy_file", { path: inDocs("essay.docx"), to: inDocs("late.docx") })).toEqual({ ok: false, reason: "Something with that name is already there: nothing is ever replaced." });
    expect(readFileSync(inDocs("late.docx"), "utf8")).toBe("made meanwhile");
  });

  it.skipIf(notWindows)("refuses a file too big to copy while the agent waits", async () => {
    const { run } = files({ fileSize: async () => 5 * 1024 ** 3 });
    expect(await run("copy_file", { path: inDocs("essay.docx"), to: inDocs("big.docx") })).toEqual({ ok: false, reason: "That file is over 1 GB: copy it in File Explorer, where you can see the progress." });
  });

  it("never logs a path", async () => {
    const { run, logged } = files();
    await run("copy_file", { path: inDocs("essay.docx"), to: inDocs("e2.docx") });
    expect(JSON.stringify(logged)).not.toMatch(/essay|agent-files|Documents/);
  });
});

describe("rename_file (undoable)", () => {
  it("is undoable, worded, needs rename, call it or name it", async () => {
    expect(toolByName("rename_file")?.risk).toBe("undoable");
    expect(describeCall({ name: "rename_file", args: { path: "C:\\a\\x.txt", name: "y" } })).toBe("Rename C:\\a\\x.txt to “y”");
    expect(workingText("rename_file")).toBe("Renaming…");
    const call = { name: "rename_file", args: { path: "x", name: "y" } };
    for (const say of ["rename my essay to final", "call it final", "name it final"]) expect(await tryCall(say, call), say).toMatchObject({ ran: 1 });
    expect(await tryCall("open my essay", call)).toMatchObject({ ran: 0, invalid: 1 });
  });

  it.skipIf(notWindows)("renames in the same folder through the helper's move, keeping the type", async () => {
    const { run, moves } = files();
    expect(await run("rename_file", { path: inDocs("essay.docx"), name: "final essay" })).toEqual({ ok: true, text: `Renamed ${inDocs("essay.docx")} to “final essay.docx”.` });
    expect(moves).toEqual([[inDocs("essay.docx"), inDocs("final essay.docx")]]);
    expect(readFileSync(inDocs("final essay.docx"), "utf8")).toBe("the essay");
    expect(await run("rename_file", { path: inDocs("School"), name: "Old school" })).toMatchObject({ ok: true });
    expect(existsSync(inDocs("Old school"))).toBe(true);
  });

  it.skipIf(notWindows)("never overwrites, never moves, never renames a user folder or a link", async () => {
    const { run, moves } = files();
    expect(await run("rename_file", { path: inDocs("essay.docx"), name: "list.docx" })).toMatchObject({ ok: true });
    writeFileSync(inDocs("taken.txt"), "keep");
    expect(await run("rename_file", { path: inDocs("list.txt"), name: "taken" })).toEqual({ ok: false, reason: "Something with that name is already there: nothing is ever replaced." });
    expect((await run("rename_file", { path: inDocs("list.txt"), name: "..\\list" })).ok).toBe(false);
    expect((await run("rename_file", { path: inDocs("list.txt"), name: "School\\list" })).ok).toBe(false);
    expect((await run("rename_file", { path: docs, name: "Docs" })).ok).toBe(false);
    expect(await run("rename_file", { path: inDocs("Linked"), name: "x" })).toEqual({ ok: false, reason: "The path goes through a link or junction: links are not followed." });
    expect((await run("rename_file", { path: inDocs("list.txt"), name: "list.bat" })).ok).toBe(false);
    expect(readFileSync(inDocs("taken.txt"), "utf8")).toBe("keep");
    expect(moves).toHaveLength(1);
  });

  it.skipIf(notWindows)("never renames a folder that holds one of the user's folders (Music inside Documents\Media)", async () => {
    mkdirSync(inDocs("Media", "Music"), { recursive: true });
    folders = { ...folders, music: inDocs("Media", "Music") };
    const { run, moves } = files();
    expect(await run("rename_file", { path: inDocs("Media"), name: "Old media" })).toEqual({ ok: false, reason: "That folder holds your Music folder: it can't be copied or renamed." });
    expect(moves).toEqual([]);
  });

  it.skipIf(notWindows)("passes on the helper's refusal, and checks the new name is there", async () => {
    const refused = files({ helper: { ...NO_RADIO_OR_MEDIA, windows: async () => [], media: async () => ({ ok: true }), power: async () => ({ ok: true }), move: async () => ({ ok: false, reason: "blocked" }) } });
    expect(await refused.run("rename_file", { path: inDocs("list.txt"), name: "x" })).toEqual({ ok: false, reason: "Windows refused: the item may be open in an app, or be a link." });
    const lying = files({ helper: { ...NO_RADIO_OR_MEDIA, windows: async () => [], media: async () => ({ ok: true }), power: async () => ({ ok: true }), move: async () => ({ ok: true }) } });
    expect(await lying.run("rename_file", { path: inDocs("list.txt"), name: "x" })).toEqual({ ok: false, reason: "Windows said it was done, but nothing has the new name." });
  });

  it.skipIf(notWindows)("a case-only rename is allowed", async () => {
    const { run } = files();
    expect(await run("rename_file", { path: inDocs("list.txt"), name: "List" })).toMatchObject({ ok: true });
    expect(readdirSync(docs)).toContain("List.txt");
  });
});
