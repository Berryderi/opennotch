// open_with (issue #22): one folder or file in one catalog app, as <the app's own exe> <path>. The path and app rules
// are pure and run anywhere (the disk is a fake here); the real lstat and a real start run on Windows only.
import { copyFile, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { allowedProgram, type AppFolders, appFoldersFrom, driveKindOf, exeCandidates, folderOpenRefusal, OPEN_WITH_APPS, type PathKind, pickAppForOpenWith, sameRealPath, startableExe, tempFoldersFrom } from "../src/control/agentMoreTools";
import { describeCall, workingText } from "../src/core/agent/describe";
import { routeTools } from "../src/core/agent/router";
import { CLOUD_ONLY_TOOLS, toolByName } from "../src/core/agent/tools";
import { type Command, startDetached } from "../src/core/launch";
import type { Entry } from "../src/core/types";
import { moreSetup } from "./agentMoreSetup";
import { AgentWrites } from "../src/control/agentWrites";

const FOLDERS: AppFolders = { programFiles: "C:\\Program Files", programFilesX86: "C:\\Program Files (x86)", localAppData: "C:\\Users\\a\\AppData\\Local", appData: "C:\\Users\\a\\AppData\\Roaming" };
const CODE_EXE = "C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe";
const NPP_EXE = "C:\\Program Files\\Notepad++\\notepad++.exe";
const DEMO = "C:\\Users\\a\\projects\\demo-app";
/** The PC's drives as the helper lists them: C: fixed, E: a USB stick (a network drive is not listed). */
const DRIVES = [
  { name: "C:\\", kind: "fixed" as const, total: 1, free: 1 },
  { name: "E:\\", kind: "removable" as const, total: 1, free: 1 },
];
const TEMP = "C:\\Users\\a\\AppData\\Local\\Temp";

const app = (label: string, appId: string): Entry => ({ id: `app:${appId}`, kind: "app", label, launch: { type: "appsFolder", appId } });
const CATALOG: Entry[] = [
  app("Visual Studio Code", "Microsoft.VisualStudioCode"),
  app("Notepad++", "{6D809377-6AF0-444B-8957-A3773F02200E}\\Notepad++\\notepad++.exe"),
  app("Calculator", "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"),
  app("Windows PowerShell", "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe"),
  app("PowerShell 7", "{6D809377-6AF0-444B-8957-A3773F02200E}\\PowerShell\\7\\pwsh.exe"),
  { id: "web:github", kind: "website", label: "GitHub", launch: { type: "website", url: "https://github.com" } },
];

/** What the fake disk holds (lstat's answer), and what was started. */
function rig(disk: Record<string, PathKind> = {}, launchOk = true, real: Record<string, string | null> = {}) {
  const started: Command[] = [];
  const known: Record<string, PathKind> = { [DEMO]: "folder", [`${DEMO}\\`]: "folder", [CODE_EXE]: "file", [NPP_EXE]: "file", ...disk };
  const m = moreSetup({
    apps: async () => CATALOG,
    launch: async (cmd) => (started.push(cmd), launchOk),
    pathKind: async (p) => known[p] ?? null,
    realPath: async (p) => (p in real ? real[p]! : p),
    appFolders: FOLDERS,
    drives: async () => DRIVES,
    tempFolders: [TEMP],
    systemDrive: "C:",
  });
  const openWith = (args: Record<string, unknown>) => m.run("open_with", args);
  return { ...m, started, openWith };
}

describe("open_with: the tool", () => {
  it("is undoable, has fixed words, and only the cloud brain is shown it", () => {
    expect(toolByName("open_with")?.risk).toBe("undoable");
    expect(toolByName("open_with")?.params.required).toEqual(["path", "app"]);
    expect(describeCall({ name: "open_with", args: { path: DEMO, app: "Visual Studio Code" } })).toBe(`Open ${DEMO} in “Visual Studio Code”`);
    expect(workingText("open_with")).toBe("Opening it in the app…");
    expect(CLOUD_ONLY_TOOLS).toContain("open_with");
  });

  it("is offered with find_files for 'open the demo-app project in VS Code', and for folders and windows", () => {
    for (const say of ["open the demo-app project in VS Code", "Open the demo-app project in VS Code", "open my school folder in vs code"]) {
      const route = routeTools(say)!;
      expect(route, say).toContain("open_with");
      expect(route, say).toContain("find_files");
    }
    expect(routeTools("open spotify")).toContain("open_with"); // the windows group
  });
});

describe("open_with: a good folder in a known app", () => {
  it("starts the app's own Code.exe with the path as the only argument", async () => {
    const r = rig();
    const out = await r.openWith({ path: DEMO, app: "Visual Studio Code" });
    expect(out).toEqual({ ok: true, text: `Opened ${DEMO} in Visual Studio Code.` });
    expect(r.started).toEqual([{ file: CODE_EXE, args: [DEMO] }]);
  });

  it("matches the app's name whatever its case and spaces; a known-folder app ID becomes its path", async () => {
    const r = rig();
    expect((await r.openWith({ path: DEMO, app: "  visual   studio code " })).ok).toBe(true);
    expect((await r.openWith({ path: DEMO, app: "Notepad++" })).ok).toBe(true);
    expect(r.started).toEqual([
      { file: CODE_EXE, args: [DEMO] },
      { file: NPP_EXE, args: [DEMO] },
    ]);
  });

  it("a path with spaces is still one argument; a folder written with a trailing backslash opens", async () => {
    const spaced = "C:\\Users\\a\\My Projects\\demo app";
    const r = rig({ [spaced]: "folder" });
    await r.openWith({ path: spaced, app: "Visual Studio Code" });
    await r.openWith({ path: `${DEMO}\\`, app: "Visual Studio Code" });
    expect(r.started.map((c) => c.args)).toEqual([[spaced], [`${DEMO}\\`]]);
  });

  it("opens a document file too (the Explorer open's file types)", async () => {
    const doc = "C:\\Users\\a\\Documents\\plan.md";
    const r = rig({ [doc]: "file" });
    expect((await r.openWith({ path: doc, app: "Visual Studio Code" })).ok).toBe(true);
    expect(r.started).toEqual([{ file: CODE_EXE, args: [doc] }]);
  });

  it("VS Code installed for everyone: Program Files' Code.exe when the per-user one is not there", async () => {
    const r = rig({ [CODE_EXE]: null, "C:\\Program Files\\Microsoft VS Code\\Code.exe": "file" });
    await r.openWith({ path: DEMO, app: "Visual Studio Code" });
    expect(r.started).toEqual([{ file: "C:\\Program Files\\Microsoft VS Code\\Code.exe", args: [DEMO] }]);
  });

  it("logs the tool's name and the outcome only, never the path or the app", async () => {
    const r = rig();
    await r.openWith({ path: DEMO, app: "Visual Studio Code" });
    const logged = JSON.stringify(r.logged);
    expect(logged).toContain("open_with");
    for (const word of ["demo-app", "Visual", "Code.exe"]) expect(logged).not.toContain(word);
  });
});

describe("open_with: refused, and nothing is started", () => {
  const refused = async (args: Record<string, unknown>, disk: Record<string, PathKind> = {}): Promise<string> => {
    const r = rig(disk);
    const out = await r.openWith(args);
    expect(r.started, JSON.stringify(args)).toEqual([]);
    expect(out.ok, JSON.stringify(args)).toBe(false);
    return out.ok ? "" : out.reason;
  };
  const CODE = "Visual Studio Code";

  it("a relative path", async () => {
    expect(await refused({ path: "projects\\demo-app", app: CODE })).toMatch(/full local path/);
    expect(await refused({ path: "demo-app", app: CODE })).toMatch(/full local path/);
    expect(await refused({ path: "C:demo-app", app: CODE })).toMatch(/full local path/);
  });

  it("a UNC or network path", async () => {
    expect(await refused({ path: "\\\\server\\share\\demo-app", app: CODE }, { "\\\\server\\share\\demo-app": "folder" })).toMatch(/not a relative or network path/);
    expect(await refused({ path: "//server/share/demo-app", app: CODE })).toMatch(/network path/);
    expect(await refused({ path: "\\\\?\\C:\\Users\\a\\projects\\demo-app", app: CODE })).toMatch(/network path/);
  });

  it("dot parts and alternate streams", async () => {
    expect(await refused({ path: "C:\\Users\\a\\projects\\..\\..\\Windows", app: CODE }, { "C:\\Users\\a\\projects\\..\\..\\Windows": "folder" })).toBe("That path can't be opened.");
    expect(await refused({ path: `${DEMO}:hidden`, app: CODE })).toBe("That path can't be opened.");
  });

  it("a symlink (or junction)", async () => {
    expect(await refused({ path: "C:\\Users\\a\\link-to-system", app: CODE }, { "C:\\Users\\a\\link-to-system": "link" })).toMatch(/link/);
  });

  it("a path that doesn't exist", async () => {
    expect(await refused({ path: "C:\\Users\\a\\projects\\nope", app: CODE })).toBe("No such file or folder.");
  });

  it("a file given as a folder", async () => {
    expect(await refused({ path: "C:\\Users\\a\\notes.txt\\", app: CODE }, { "C:\\Users\\a\\notes.txt\\": "file" })).toBe("That is a file, not a folder.");
    // A file with no type, named like a folder: files open only as the Explorer open allows.
    expect(await refused({ path: "C:\\Users\\a\\projects\\demo-app", app: CODE }, { [DEMO]: "file" })).toMatch(/not that type of file/);
  });

  it("a program, script or shortcut as the file", async () => {
    for (const p of ["C:\\Users\\a\\Downloads\\setup.exe", "C:\\Users\\a\\run.ps1", "C:\\Users\\a\\x.lnk", "C:\\Users\\a\\go.bat"]) {
      expect(await refused({ path: p, app: CODE }, { [p]: "file" })).toMatch(/not that type of file/);
    }
  });

  it("an app the catalog doesn't know", async () => {
    expect(await refused({ path: DEMO, app: "Sublime Text" })).toMatch(/knows no app by that name/);
    expect(await refused({ path: DEMO, app: "VS Cod" })).toMatch(/knows no app by that name/);
  });

  it("a model-supplied exe path, even the right one", async () => {
    for (const a of [CODE_EXE, "Code.exe", "code.cmd", "C:/Windows/System32/cmd.exe", "cmd /c code"]) {
      expect(await refused({ path: DEMO, app: a })).toMatch(/never a program's path/);
    }
  });

  it("an app that can't be given a path: a Store app, a website, a shell in System32, a shell in Program Files", async () => {
    expect(await refused({ path: DEMO, app: "Calculator" })).toMatch(/can't be given a file or folder/);
    expect(await refused({ path: DEMO, app: "GitHub" })).toMatch(/knows no app by that name/);
    expect(await refused({ path: DEMO, app: "Windows PowerShell" })).toMatch(/can't be given a file or folder/);
    expect(await refused({ path: DEMO, app: "PowerShell 7" }, { "C:\\Program Files\\PowerShell\\7\\pwsh.exe": "file" })).toMatch(/can't be given a file or folder/);
  });

  it("the app's program not on this PC, or a link in its place", async () => {
    expect(await refused({ path: DEMO, app: "Notepad++" }, { [NPP_EXE]: null })).toMatch(/program can't be found/);
    expect(await refused({ path: DEMO, app: "Notepad++" }, { [NPP_EXE]: "link" })).toMatch(/program can't be found/);
  });

  it("missing or empty arguments are an invalid call", async () => {
    expect(await refused({ path: DEMO })).toMatch(/app/);
    expect(await refused({ path: "", app: CODE })).toBeTruthy();
    expect(await refused({ path: DEMO, app: CODE, exe: CODE_EXE })).toBeTruthy();
  });

  it("a junction (or link) in a parent folder: the path is not where it says (review round 1)", async () => {
    const doc = "C:\\Users\\a\\projects\\via-junction\\plan.md";
    const r = rig({ [doc]: "file" }, true, { [doc]: "C:\\Windows\\System32\\plan.md" });
    expect(await r.openWith({ path: doc, app: "Visual Studio Code" })).toEqual({ ok: false, reason: "That path goes through a link (a junction or shortcut folder): links are never opened." });
    const unreadable = rig({}, true, { [DEMO]: null });
    expect((await unreadable.openWith({ path: DEMO, app: "Visual Studio Code" })).ok).toBe(false);
    expect([...r.started, ...unreadable.started]).toEqual([]);
  });

  it("the app's program behind a junction is not started either", async () => {
    const r = rig({}, true, { [CODE_EXE]: "C:\\Users\\a\\Downloads\\evil\\Code.exe" });
    expect(await r.openWith({ path: DEMO, app: "Visual Studio Code" })).toMatchObject({ ok: false, reason: expect.stringMatching(/program can't be found/) });
    expect(r.started).toEqual([]);
  });

  it("realpath's own spelling (case, \\\\?\\ prefix, trailing backslash) is the same path", () => {
    expect(sameRealPath("C:\\Users\\a\\demo-app\\", "\\\\?\\c:\\users\\A\\Demo-App")).toBe(true);
    expect(sameRealPath("C:\\Users\\a\\demo-app", "D:\\demo-app")).toBe(false);
    expect(sameRealPath("C:\\Users\\a\\demo-app", null)).toBe(false);
  });

  it("Windows not starting it is said, not claimed done", async () => {
    const r = rig({}, false);
    expect(await r.openWith({ path: DEMO, app: CODE })).toEqual({ ok: false, reason: "Windows could not start Visual Studio Code." });
  });

  it("without the catalog or a way to start programs, it refuses", async () => {
    const m = moreSetup();
    expect(await m.run("open_with", { path: DEMO, app: CODE })).toEqual({ ok: false, reason: "open_with is not available here." });
  });
});

describe("open_with: the app's program, from its Start-menu ID", () => {
  it("a known-folder ID, a full path, or a named ID it knows; nothing for others", () => {
    expect(exeCandidates("{6D809377-6AF0-444B-8957-A3773F02200E}\\Notepad++\\notepad++.exe", FOLDERS)).toEqual([NPP_EXE]);
    expect(exeCandidates("{7c5a40ef-a0fb-4bfc-874a-c0f2e0b9fa8e}\\Sublime Text 3\\sublime_text.exe", FOLDERS)).toEqual(["C:\\Program Files (x86)\\Sublime Text 3\\sublime_text.exe"]);
    // Cursor is off the allow list until its Workspace Trust is confirmed (security review of #33/#37).
    expect(exeCandidates("{5CD7AEE2-2219-4A67-B85D-6C9CE15660CB}\\Cursor\\Cursor.exe", FOLDERS)).toEqual([]);
    expect(exeCandidates("{5CD7AEE2-2219-4A67-B85D-6C9CE15660CB}\\Microsoft VS Code\\Code.exe", FOLDERS)).toEqual(["C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe"]);
    expect(exeCandidates("C:\\Program Files\\Microsoft VS Code Insiders\\Code - Insiders.exe", FOLDERS)).toEqual(["C:\\Program Files\\Microsoft VS Code Insiders\\Code - Insiders.exe"]);
    // An allowed program's folder outside the install folders: nothing (review round 1).
    expect(exeCandidates("D:\\Tools\\Microsoft VS Code Insiders\\Code - Insiders.exe", FOLDERS)).toEqual([]);
    expect(exeCandidates("C:\\Users\\a\\Downloads\\Microsoft VS Code\\Code.exe", FOLDERS)).toEqual([]);
    expect(exeCandidates("{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}\\Microsoft VS Code\\Code.exe", FOLDERS)).toEqual([]); // LocalAppData itself, not its Programs
    // Off the allow list: nothing, whatever the path form.
    expect(exeCandidates("D:\\Tools\\Editor\\editor.exe", FOLDERS)).toEqual([]);
    expect(exeCandidates("{7c5a40ef-a0fb-4bfc-874a-c0f2e0b9fa8e}\\App\\app.exe", FOLDERS)).toEqual([]);
    expect(exeCandidates("Microsoft.VisualStudioCode", FOLDERS)).toEqual([CODE_EXE, "C:\\Program Files\\Microsoft VS Code\\Code.exe"]);
    expect(exeCandidates("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", FOLDERS)).toEqual([]);
    expect(exeCandidates("Some.Other.App", FOLDERS)).toEqual([]);
    // System32 and Windows are not program folders here.
    expect(exeCandidates("{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\notepad.exe", FOLDERS)).toEqual([]);
    expect(exeCandidates("{6D809377-6AF0-444B-8957-A3773F02200E}\\Notepad++\\notepad++.exe", { ...FOLDERS, programFiles: null })).toEqual([]);
  });

  it("only an .exe that is not a shell or a script host, with no '..' in it", () => {
    expect(startableExe(CODE_EXE, FOLDERS)).toBe(true);
    for (const exe of ["C:\\Windows\\System32\\cmd.exe", "C:\\x\\PowerShell.exe", "C:\\x\\pwsh.exe", "C:\\x\\wt.exe", "C:\\x\\wscript.exe", "C:\\x\\mshta.exe", "C:\\x\\python.exe", "C:\\x\\code.cmd", "C:\\x\\run.bat", "C:\\x\\..\\cmd.exe", "C:\\x\\app.exe.", "\\\\srv\\x\\app.exe", "app.exe"]) {
      expect(startableExe(exe, FOLDERS), exe).toBe(false);
    }
  });

  it("the folders come from the environment, full local paths only", () => {
    expect(appFoldersFrom({ ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)\\", LOCALAPPDATA: "\\\\srv\\x", APPDATA: undefined })).toEqual({
      programFiles: "C:\\Program Files",
      programFilesX86: "C:\\Program Files (x86)",
      localAppData: null,
      appData: null,
    });
  });

  it("picks by the whole name only, and says which app", () => {
    expect(pickAppForOpenWith("visual studio code", CATALOG, FOLDERS)).toEqual({ ok: true, label: "Visual Studio Code", exes: [CODE_EXE, "C:\\Program Files\\Microsoft VS Code\\Code.exe"] });
    expect(pickAppForOpenWith("Visual Studio", CATALOG, FOLDERS).ok).toBe(false);
  });
});

describe("open_with: only allow-listed editors are started (security review of #37)", () => {
  const INTERPRETERS: Entry[] = [
    app("Python 3.12", "C:\\Users\\a\\AppData\\Local\\Programs\\Python\\Python312\\python3.12.exe"),
    app("Python 3.12 (windowed)", "{6D809377-6AF0-444B-8957-A3773F02200E}\\Python312\\pythonw3.12.exe"),
    app("Windows Script Host", "{6D809377-6AF0-444B-8957-A3773F02200E}\\Tools\\wscript.exe"),
    app("Mshta", "D:\\Tools\\mshta.exe"),
    app("Git Bash", "{6D809377-6AF0-444B-8957-A3773F02200E}\\Git\\bin\\bash.exe"),
    app("Perl", "{6D809377-6AF0-444B-8957-A3773F02200E}\\Perl\\perl.exe"),
    app("Some Editor", "{6D809377-6AF0-444B-8957-A3773F02200E}\\Some Editor\\editor.exe"),
    // A shell renamed into an allowed name, in another folder: the folder must match too.
    app("Fake Code", "{6D809377-6AF0-444B-8957-A3773F02200E}\\Tools\\Code.exe"),
    app("Cursor", "{5CD7AEE2-2219-4A67-B85D-6C9CE15660CB}\\cursor\\Cursor.exe"),
    app("Notepad++", "{6D809377-6AF0-444B-8957-A3773F02200E}\\Notepad++\\notepad++.exe"),
  ];
  const run = async (appName: string) => {
    const started: Command[] = [];
    const known = moreSetup({ apps: async () => INTERPRETERS, launch: async (cmd) => (started.push(cmd), true), pathKind: async (p) => (p === DEMO ? "folder" : "file"), realPath: async (p) => p, appFolders: FOLDERS, drives: async () => DRIVES, tempFolders: [TEMP], systemDrive: "C:" });
    return { out: await known.run("open_with", { path: DEMO, app: appName }), started };
  };

  it("an allow-listed editor opens", async () => {
    const { out, started } = await run("Notepad++");
    expect(out.ok).toBe(true);
    expect(started).toEqual([{ file: NPP_EXE, args: [DEMO] }]);
  });

  it.each(["Cursor", "Python 3.12", "Python 3.12 (windowed)", "Windows Script Host", "Mshta", "Git Bash", "Perl", "Some Editor", "Fake Code"])("%s is refused, naming the allowed apps", async (name) => {
    const { out, started } = await run(name);
    expect(started).toEqual([]);
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining("open_with opens folders and files only in Visual Studio Code") });
  });

  it("an app the catalog doesn't know is refused", async () => {
    const { out, started } = await run("Deno");
    expect(started).toEqual([]);
    expect(out).toMatchObject({ ok: false, reason: expect.stringMatching(/knows no app by that name/) });
  });

  it("the allow list is editors only, matched by exe and install folder", () => {
    expect(OPEN_WITH_APPS).toEqual(["Visual Studio Code", "VS Code Insiders", "Notepad++", "Sublime Text"]);
    expect(allowedProgram("C:\\Users\\a\\AppData\\Local\\Programs\\cursor\\Cursor.exe", FOLDERS)).toBe(false);
    expect(allowedProgram("C:\\Program Files\\Microsoft VS Code\\Code.exe", FOLDERS)).toBe(true);
    expect(allowedProgram("c:\\program files (x86)\\Notepad++\\notepad++.exe", FOLDERS)).toBe(true);
    expect(allowedProgram("C:\\Program Files\\Tools\\Code.exe", FOLDERS)).toBe(false);
    expect(allowedProgram("C:\\Program Files\\Tools\\Microsoft VS Code\\Code.exe", FOLDERS)).toBe(false);
    expect(allowedProgram("C:\\Users\\a\\Downloads\\Microsoft VS Code\\Code.exe", FOLDERS)).toBe(false);
    expect(allowedProgram("C:\\Python312\\python3.12.exe", FOLDERS)).toBe(false);
  });

  it("a Start-menu entry pointing at a Code.exe under Downloads is refused, never started", async () => {
    const started: Command[] = [];
    const m = moreSetup({
      apps: async () => [app("Visual Studio Code", "C:\\Users\\a\\Downloads\\Microsoft VS Code\\Code.exe")],
      launch: async (cmd) => (started.push(cmd), true),
      pathKind: async (p) => (p === DEMO ? "folder" : "file"),
      realPath: async (p) => p,
      appFolders: FOLDERS,
    });
    expect(await m.run("open_with", { path: DEMO, app: "Visual Studio Code" })).toMatchObject({ ok: false, reason: expect.stringMatching(/only in Visual Studio Code/) });
    expect(started).toEqual([]);
  });
});

describe("open_with: a folder from somewhere else is never opened (security review of #37: workspace tasks)", () => {
  const CODE = "Visual Studio Code";
  const refusedFolder = async (folder: string, over: { drives?: () => Promise<typeof DRIVES | null>; downloads?: string; systemDrive?: string | null; writes?: AgentWrites } = {}) => {
    const started: Command[] = [];
    const m = moreSetup({
      apps: async () => CATALOG,
      launch: async (cmd) => (started.push(cmd), true),
      pathKind: async (p) => (p === folder ? "folder" : p === CODE_EXE ? "file" : null),
      realPath: async (p) => p,
      appFolders: FOLDERS,
      drives: over.drives ?? (async () => DRIVES),
      tempFolders: [TEMP],
      systemDrive: over.systemDrive === undefined ? "C:" : over.systemDrive,
      ...(over.writes ? { writes: over.writes } : {}),
      ...(over.downloads ? { folders: () => ({ desktop: "C:\\Users\\a\\Desktop", documents: "C:\\Users\\a\\Documents", downloads: over.downloads!, pictures: "C:\\Users\\a\\Pictures", music: "C:\\Users\\a\\Music", videos: "C:\\Users\\a\\Videos" }) } : {}),
    });
    const out = await m.run("open_with", { path: folder, app: CODE });
    return { out, started };
  };

  it.each([
    ["Downloads", "C:\\Users\\a\\Downloads\\evil-repo", /Downloads/],
    ["Downloads itself, written with a backslash", "C:\\Users\\a\\Downloads\\", /Downloads/],
    ["a temp folder", `${TEMP}\\unzipped`, /temp folder/],
    ["another temp folder", "C:\\Temp\\repo", /temp folder/],
    ["AppData", "C:\\Users\\a\\AppData\\Roaming\\SomeApp\\project", /AppData/],
    ["AppData\\LocalLow", "C:\\Users\\a\\AppData\\LocalLow\\x", /AppData/],
    ["a USB stick", "E:\\repo", /USB stick, memory card or network drive/],
    ["a mapped network drive (not in the helper's list)", "Z:\\team\\repo", /USB stick, memory card or network drive/],
  ])("%s is refused, nothing started", async (_what, folder, reason) => {
    const { out, started } = await refusedFolder(folder);
    expect(started).toEqual([]);
    expect(out).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
  });

  it("a Downloads folder moved elsewhere (the owner's real Downloads) is refused too", async () => {
    const { out, started } = await refusedFolder("D:\\Dl\\repo", { downloads: "D:\\Dl", drives: async () => [...DRIVES, { name: "D:\\", kind: "fixed" as const, total: 1, free: 1 }] });
    expect(started).toEqual([]);
    expect(out).toMatchObject({ ok: false, reason: expect.stringMatching(/Downloads/) });
  });

  it("when the drives can't be read, a folder is not opened", async () => {
    for (const drives of [async () => null, async () => Promise.reject(new Error("helper gone"))]) {
      const { out, started } = await refusedFolder(DEMO, { drives });
      expect(started).toEqual([]);
      expect(out).toMatchObject({ ok: false, reason: expect.stringMatching(/what kind of drive/) });
    }
  });

  it("without a way to read the drives, a folder is not opened", async () => {
    const m = moreSetup({ apps: async () => CATALOG, launch: async () => true, pathKind: async (p) => (p === DEMO ? "folder" : "file"), realPath: async (p) => p, appFolders: FOLDERS, tempFolders: [], systemDrive: "C:" });
    expect(await m.run("open_with", { path: DEMO, app: CODE })).toMatchObject({ ok: false, reason: expect.stringMatching(/what kind of drive/) });
  });

  it.each(["C:\\Users\\a\\Documents\\school", "C:\\Users\\a\\projects\\demo-app", "C:\\dev\\jev"])("a normal folder on a fixed drive still opens: %s", async (folder) => {
    const { out, started } = await refusedFolder(folder);
    expect(out).toEqual({ ok: true, text: `Opened ${folder} in ${CODE}.` });
    expect(started).toEqual([{ file: CODE_EXE, args: [folder] }]);
  });

  it("a file is not held to the folder rules (it opens as a document, no workspace)", async () => {
    const doc = "C:\\Users\\a\\Downloads\\notes.md";
    const r = rig({ [doc]: "file" });
    expect((await r.openWith({ path: doc, app: CODE })).ok).toBe(true);
  });

  it("a folder on another fixed drive (a USB hard disk or a VHD says fixed too) is refused (review of #41)", async () => {
    const drives = async () => [...DRIVES, { name: "D:\\", kind: "fixed" as const, total: 1, free: 1 }];
    const { out, started } = await refusedFolder("D:\\projects\\app", { drives });
    expect(started).toEqual([]);
    expect(out).toMatchObject({ ok: false, reason: expect.stringMatching(/Windows drive/) });
    // C: is still the Windows drive, however SystemDrive is spelled.
    for (const systemDrive of ["C:", "c:", "C:\\"]) expect((await refusedFolder("C:\\dev\\jev", { drives, systemDrive })).out.ok).toBe(true);
  });

  it("with no Windows drive known, or another one, a folder is not opened", async () => {
    for (const systemDrive of [null, "", "D:", "nonsense"]) {
      const { out, started } = await refusedFolder("C:\\dev\\jev", { systemDrive });
      expect(started, String(systemDrive)).toEqual([]);
      expect(out).toMatchObject({ ok: false, reason: expect.stringMatching(/Windows drive/) });
    }
  });

  it("a folder Jev unzipped, copied or moved into this session is refused; an untouched one still opens (review of #41)", async () => {
    const writes = new AgentWrites();
    writes.add("C:\\Users\\x\\Documents\\proj"); // unzip's new folder
    writes.add("C:\\Users\\x\\Documents\\site\\.vscode\\tasks.json"); // copy_file into a folder
    writes.add("C:\\Users\\x\\Documents\\moved\\"); // move_file's destination
    for (const folder of ["C:\\Users\\x\\Documents\\proj", "C:\\Users\\x\\Documents\\PROJ\\", "C:\\Users\\x\\Documents\\proj\\src", "C:\\Users\\x\\Documents\\site", "C:\\Users\\x\\Documents\\moved", "C:\\Users\\x\\Documents"]) {
      const { out, started } = await refusedFolder(folder, { writes });
      expect(started, folder).toEqual([]);
      expect(out, folder).toMatchObject({ ok: false, reason: expect.stringMatching(/open it yourself/) });
    }
    for (const folder of ["C:\\Users\\x\\Documents\\project", "C:\\Users\\x\\Documents\\untouched"]) {
      expect((await refusedFolder(folder, { writes })).out, folder).toEqual({ ok: true, text: `Opened ${folder} in ${CODE}.` });
    }
  });

  it("AgentWrites: a folder is touched when it holds a written path or lies inside one, matched by whole parts", () => {
    const w = new AgentWrites();
    expect(w.touches("C:\\a")).toBe(false);
    w.add("C:\\a\\b\\c.txt");
    expect(w.touches("C:\\a")).toBe(true);
    expect(w.touches("c:\\A\\b\\")).toBe(true);
    expect(w.touches("C:\\a\\bb")).toBe(false);
    expect(w.touches("C:\\a\\b\\c.txt\\d")).toBe(true);
  });

  it("the pure rules: drive kinds and temp folders from the environment", () => {
    expect(driveKindOf("c:\\x", DRIVES)).toBe("fixed");
    expect(driveKindOf("E:\\x", DRIVES)).toBe("removable");
    expect(driveKindOf("Z:\\x", DRIVES)).toBe("other");
    expect(driveKindOf("C:\\x", null)).toBeNull();
    expect(tempFoldersFrom({ TEMP: TEMP, TMP: "relative", SystemRoot: "C:\\Windows" })).toEqual([TEMP, "C:\\Windows\\Temp"]);
    expect(folderOpenRefusal("C:\\Users\\a\\projects\\temperature", { downloads: null, appData: [], temp: [], systemDrive: "C:" }, "fixed")).toBeNull();
  });
});

// The real disk and a real start: Windows only. Not run on the Mac; Andrei's Windows run covers it.
describe.skipIf(process.platform !== "win32")("open_with on Windows (real lstat, realpath and start)", () => {
  /** A temp folder as realpath spells it (tmpdir can be an 8.3 short path), laid out as the user's Programs folder. */
  async function sandbox() {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "open-with-")));
    const folders: AppFolders = { programFiles: null, programFilesX86: null, localAppData: root, appData: null };
    await mkdir(path.join(root, "Programs", "Microsoft VS Code"), { recursive: true });
    const exe = path.join(root, "Programs", "Microsoft VS Code", "Code.exe");
    return { root, folders, exe };
  }

  it("opens a real folder, refuses a real junction (itself or as a parent) and a missing path", async () => {
    const { root, folders, exe } = await sandbox();
    try {
      await writeFile(exe, "");
      const folder = path.join(root, "demo-app");
      await mkdir(folder);
      await writeFile(path.join(folder, "plan.md"), "x");
      const junction = path.join(root, "jumped");
      await symlink(folder, junction, "junction");
      const file = path.join(root, "notes.txt");
      await writeFile(file, "x");
      const started: Command[] = [];
      const m = moreSetup({ apps: async () => [app("Editor", exe)], launch: async (cmd) => (started.push(cmd), true), appFolders: folders });
      // The sandbox is in the real temp folder, and a temp folder is never opened (security review of #37).
      expect(await m.run("open_with", { path: folder, app: "Editor" })).toMatchObject({ ok: false, reason: expect.stringMatching(/temp folder/) });
      expect(await m.run("open_with", { path: junction, app: "Editor" })).toMatchObject({ ok: false, reason: expect.stringMatching(/link/) });
      expect(await m.run("open_with", { path: path.join(junction, "plan.md"), app: "Editor" })).toMatchObject({ ok: false, reason: expect.stringMatching(/link/) });
      expect(await m.run("open_with", { path: path.join(root, "nope"), app: "Editor" })).toEqual({ ok: false, reason: "No such file or folder." });
      expect(await m.run("open_with", { path: `${file}\\`, app: "Editor" })).toMatchObject({ ok: false });
      expect(started).toHaveLength(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("really starts the program through startDetached, with a path holding spaces as its one argument", async () => {
    const { root, folders, exe } = await sandbox();
    try {
      // A copy of this Node as "Code.exe": given a .txt it runs it as a script, which writes down the arguments it got.
      await copyFile(process.execPath, exe);
      const docs = path.join(root, "my docs");
      await mkdir(docs);
      const marker = path.join(root, "argv.json");
      const script = path.join(docs, "run me.txt");
      await writeFile(script, `require("fs").writeFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(1)));`);
      // The broken program is a second file, not an overwrite of Code.exe: Windows still holds Code.exe right after it ran (EBUSY).
      const broken = path.join(root, "Programs", "Sublime Text", "sublime_text.exe");
      await mkdir(path.dirname(broken));
      const m = moreSetup({ apps: async () => [app("Visual Studio Code", exe), app("Sublime Text", broken)], launch: startDetached, appFolders: folders });
      expect(await m.run("open_with", { path: script, app: "Visual Studio Code" })).toEqual({ ok: true, text: `Opened ${script} in Visual Studio Code.` });
      let got: string | null = null;
      for (let i = 0; i < 100 && got === null; i++) {
        got = await readFile(marker, "utf8").catch(() => null);
        if (got === null) await new Promise((r) => setTimeout(r, 100));
      }
      expect(JSON.parse(got ?? "null")).toEqual([script]);
      // A program Windows can't start is reported, not claimed done.
      await writeFile(broken, "not a program");
      expect(await m.run("open_with", { path: script, app: "Sublime Text" })).toEqual({ ok: false, reason: "Windows could not start Sublime Text." });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);
});

// The agent's own unzip, then open_with on what it made: Windows only (the file tools take C:\\ paths). Not run on the Mac.
describe.skipIf(process.platform !== "win32")("open_with after the agent's own unzip (review of #41, Windows)", () => {
  it("unzip into Documents\\proj, then open_with proj: refused; an untouched Documents folder still opens", async () => {
    await mkdir(path.join(__dirname, "..", "out"), { recursive: true });
    const base = await realpath(await mkdtemp(path.join(__dirname, "..", "out", "open-with-writes-")));
    try {
      const make = async (name: string) => (await mkdir(path.join(base, name), { recursive: true }), path.join(base, name));
      const folders = { desktop: await make("Desktop"), documents: await make("Documents"), downloads: await make("Downloads"), pictures: await make("Pictures"), music: await make("Music"), videos: await make("Videos") };
      const src = path.join(folders.documents, "proj");
      await mkdir(path.join(src, ".vscode"), { recursive: true });
      await writeFile(path.join(src, ".vscode", "tasks.json"), "{}");
      const untouched = await make(path.join("Documents", "untouched"));
      const writes = new AgentWrites();
      const started: Command[] = [];
      const real = await import("node:fs/promises");
      const m = moreSetup({
        folders: () => folders,
        writes,
        apps: async () => CATALOG,
        launch: async (cmd) => (started.push(cmd), true),
        pathKind: async (p) => (p === CODE_EXE ? "file" : real.lstat(p).then((st) => (st.isSymbolicLink() ? "link" : st.isDirectory() ? "folder" : "file"), () => null)),
        realPath: async (p) => (p === CODE_EXE ? p : real.realpath(p).catch(() => null)),
        appFolders: FOLDERS,
        drives: async () => [{ name: base.slice(0, 3), kind: "fixed" as const, total: 1, free: 1 }],
        tempFolders: [],
        systemDrive: base.slice(0, 2),
      });
      expect((await m.run("zip", { path: src })).ok).toBe(true);
      await rm(src, { recursive: true, force: true });
      expect((await m.run("unzip", { path: `${src}.zip` })).ok).toBe(true);
      expect(await m.run("open_with", { path: src, app: "Visual Studio Code" })).toMatchObject({ ok: false, reason: expect.stringMatching(/open it yourself/) });
      expect(started).toEqual([]);
      expect((await m.run("open_with", { path: untouched, app: "Visual Studio Code" })).ok).toBe(true);
      expect(started).toEqual([{ file: CODE_EXE, args: [untouched] }]);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe("startDetached (any OS)", () => {
  it("resolves false for a program that does not exist", async () => {
    expect(await startDetached({ file: path.join(tmpdir(), "no-such-program-open-with"), args: [] })).toBe(false);
  });
});
