import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { UserFolders } from "../src/core/agent/actPaths";
import { MAX_FOLDER_ITEMS } from "../src/core/agent/folders";
import type { Logger } from "../src/core/log";
import { ACT_READ_TOOLS, ACT_UNDOABLE_TOOLS, agentActTools } from "../src/control/agentActTools";
import { toolByName } from "../src/core/agent/tools";

// Jev's file tools take only full Windows paths (C:\...) into the Windows user folders, and these tests make junctions
// and Zone.Identifier marks: the ones that touch those folders on disk run on Windows only (the Windows run before each merge covers them).
const notWindows = process.platform !== "win32";

// Real folders under the repo's ignored out/ folder (the system temp folder is inside AppData, which is refused).
const OUT = path.join(__dirname, "..", "out");
let base = "";
let folders: UserFolders;
let docs = "";

beforeAll(() => {
  mkdirSync(OUT, { recursive: true });
  base = mkdtempSync(path.join(OUT, "agent-folders-"));
  const make = (name: string) => {
    const p = path.join(base, name);
    mkdirSync(p, { recursive: true });
    return p;
  };
  docs = make("Documents");
  folders = { desktop: make("Desktop"), documents: docs, downloads: make("Downloads"), pictures: make("Pictures"), music: make("Music"), videos: make("Videos") };
  const at = (p: string, minutes: number) => utimesSync(p, new Date(Date.UTC(2026, 10, 1, 0, minutes)), new Date(Date.UTC(2026, 10, 1, 0, minutes)));
  writeFileSync(path.join(docs, "b notes.txt"), "secret contents");
  at(path.join(docs, "b notes.txt"), 3);
  writeFileSync(path.join(docs, "A essay.docx"), "x");
  at(path.join(docs, "A essay.docx"), 1);
  mkdirSync(path.join(docs, "Projects"));
  at(path.join(docs, "Projects"), 2);
  mkdirSync(path.join(base, "elsewhere"));
  symlinkSync(path.join(base, "elsewhere"), path.join(docs, "Linked"), "junction");
  const many = make("Downloads\\Many");
  for (let i = 0; i < MAX_FOLDER_ITEMS + 5; i += 1) writeFileSync(path.join(many, `f${String(i).padStart(3, "0")}.txt`), "");
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

function setup() {
  const logged: { event: string; data: Record<string, unknown> }[] = [];
  const push = (event: string, data: Record<string, unknown> = {}) => void logged.push({ event, data });
  const log: Logger = { info: push, warn: push, error: push };
  const run = agentActTools({
    executor: { run: async () => ({ ok: true }) },
    helper: { windows: async () => [], setVolume: async () => null, brightness: async () => null, theme: async () => ({ apps: "light", system: "light" }) },
    screens: () => [],
    folders: () => folders,
    log,
  });
  return { run, logged };
}

describe("the act runner's tool lists match tools.ts' risk classes", () => {
  it("list_folder is a read, everything else an undoable tool", () => {
    expect([...ACT_READ_TOOLS]).toEqual(["list_folder"]);
    for (const name of ACT_READ_TOOLS) expect(toolByName(name)?.risk, name).toBe("read");
    for (const name of ACT_UNDOABLE_TOOLS) expect(toolByName(name)?.risk, name).toBe("undoable");
  });
});

describe("list_folder: names in one of the user's folders (folders.ts wording)", () => {
  it.skipIf(notWindows)("lists a known folder by its word, newest first, folders marked, links not followed", async () => {
    const { run } = setup();
    for (const folder of ["documents", "My Documents"]) {
      const r = await run("list_folder", { folder });
      expect(r.ok, folder).toBe(true);
      if (!r.ok) continue;
      const lines = r.text.split("\n");
      expect(lines[0]).toContain(`4 items in ${docs}`);
      // The junction was made just now, so it is the newest: the other three keep their set times' order.
      expect(lines.slice(1).filter((l) => !l.startsWith("Linked"))).toEqual(["b notes.txt", "Projects (folder)", "A essay.docx"]);
      expect(lines).toContain("Linked (link, not followed) (newest)");
      expect(r.text).not.toContain("secret contents");
    }
  });

  it.skipIf(notWindows)("lists a full path below a user folder, and an empty folder", async () => {
    const { run } = setup();
    expect(await run("list_folder", { folder: path.join(docs, "Projects") })).toEqual({ ok: true, text: `${path.join(docs, "Projects")} is empty.` });
  });

  it.skipIf(notWindows)("stops at the fixed number of names and says how many more", async () => {
    const { run } = setup();
    const r = await run("list_folder", { folder: path.join(folders.downloads, "Many") });
    expect(r.ok && r.text.split("\n")).toHaveLength(MAX_FOLDER_ITEMS + 2);
    expect(r.ok && r.text).toContain("… and 5 more");
  });

  const refusals: [string, () => string, string][] = [
    ["a path outside the user's folders", () => path.join(base, "elsewhere"), "inside your"],
    ["a junction", () => path.join(docs, "Linked"), "link"],
    ["a file", () => path.join(docs, "b notes.txt"), "a file"],
    ["a missing folder", () => path.join(docs, "Nope"), "No such"],
    ["AppData", () => "C:\\Users\\someone\\AppData\\Roaming", "AppData"],
    ["an 8.3 name", () => `${docs}\\PROJEC~1`, "find_files"],
    ["a drive root", () => "C:\\", "inside your"],
    ["an unknown word", () => "secrets", "find_files"],
  ];
  // These rows build their paths from the on-disk folders, so they need Windows (see notWindows).
  const WINDOWS_ONLY_ROWS = new Set(["a path outside the user's folders", "a junction", "a file", "a missing folder"]);
  for (const [what, p, word] of refusals) {
    it.skipIf(notWindows && WINDOWS_ONLY_ROWS.has(what))(`refuses ${what}`, async () => {
      const { run } = setup();
      const r = await run("list_folder", { folder: p() });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain(word);
    });
  }
});

describe("make_folder { name, place }: one new folder in one of the user's folders", () => {
  it.skipIf(notWindows)("makes it, reads it back and says so in the agreed words", async () => {
    const { run } = setup();
    expect(await run("make_folder", { name: "Trip photos", place: "documents" })).toEqual({ ok: true, text: 'Made the folder "Trip photos" in Documents.' });
    expect(statSync(path.join(docs, "Trip photos")).isDirectory()).toBe(true);
  });

  it.skipIf(notWindows)("refuses a name that is already there, file or folder, and changes nothing", async () => {
    const { run } = setup();
    for (const name of ["Projects", "projects", "b notes.txt"]) {
      const r = await run("make_folder", { name, place: "documents" });
      expect(!r.ok && r.reason, name).toContain("already there");
    }
  });

  const refusals: [string, Record<string, unknown>, string][] = [
    ["a path as the name", { name: "a\\b", place: "documents" }, "can't hold"],
    ["a parent step as the name", { name: "..", place: "documents" }, "dot"],
    ["a reserved name", { name: "nul", place: "documents" }, "reserved"],
    ["an 8.3 name", { name: "PROGRA~1", place: "documents" }, "8.3"],
    ["AppData as the name", { name: "AppData", place: "documents" }, "AppData"],
    ["a place not on the list", { name: "x", place: "C:\\Windows" }, "place"],
    ["the old argument shape", { folder: "documents", name: "x" }, "folder"],
  ];
  for (const [what, args, word] of refusals) {
    it(`refuses ${what}`, async () => {
      const { run } = setup();
      const r = await run("make_folder", args);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain(word);
    });
  }

  it("made nothing outside", () => {
    expect(existsSync(path.join(base, "elsewhere", "x"))).toBe(false);
  });

  it("logs the tool and the outcome only, never a name or a path", async () => {
    const { run, logged } = setup();
    await run("list_folder", { folder: "documents" });
    await run("make_folder", { name: "Hidden plans", place: "documents" });
    const all = JSON.stringify(logged);
    expect(all).not.toContain("plans");
    expect(all).not.toContain("essay");
    expect(logged.filter((l) => l.event === "agent_act").map((l) => l.data.tool)).toEqual(["list_folder", "make_folder"]);
  });
});
