import { describe, expect, it } from "vitest";
import { folderName, insideOrSame, relativePathReason, userPath, USER_FOLDER_NAMES, type UserFolders } from "../src/core/agent/actPaths";

const HOME = String.raw`C:\Users\casey`;
const folders: UserFolders = {
  desktop: String.raw`C:\Users\casey\OneDrive\Desktop`,
  documents: String.raw`C:\Users\casey\OneDrive\Documents`,
  downloads: String.raw`C:\Users\casey\Downloads`,
  pictures: String.raw`C:\Users\casey\Pictures`,
  music: String.raw`C:\Users\casey\Music`,
  videos: String.raw`C:\Users\casey\Videos`,
};
const DOCS = folders.documents;

describe("userPath: only paths inside the user's own folders", () => {
  it("accepts a path inside each of the six folders, and says which one", () => {
    for (const name of USER_FOLDER_NAMES) {
      const r = userPath(`${folders[name]}\\sub\\file.txt`, folders);
      expect(r, name).toEqual({ ok: true, at: { path: `${folders[name]}\\sub\\file.txt`, root: folders[name], folder: name, parts: ["sub", "file.txt"] } });
    }
  });

  it("matches the folder whatever the case, keeps the path as given, and takes forward slashes", () => {
    const r = userPath(String.raw`c:\users\CASEY\downloads\Setup.EXE`, folders);
    expect(r.ok && r.at.folder).toBe("downloads");
    expect(r.ok && r.at.parts).toEqual(["Setup.EXE"]);
    const slashed = userPath("C:/Users/casey/Downloads/a b/c.txt", folders);
    expect(slashed.ok && slashed.at.path).toBe(String.raw`C:\Users\casey\Downloads\a b\c.txt`);
  });

  it("the folder itself only when asked for (listing it, making a folder in it), never to delete or move", () => {
    expect(userPath(DOCS, folders).ok).toBe(false);
    const r = userPath(`${DOCS}\\`, folders, { root: "allow" });
    expect(r).toEqual({ ok: true, at: { path: DOCS, root: DOCS, folder: "documents", parts: [] } });
    const refused = userPath(DOCS, folders);
    expect(!refused.ok && refused.reason).toContain("Documents folder itself");
  });

  const refusals: [string, string, string][] = [
    ["a parent step", `${DOCS}\\..\\..\\..\\Windows\\System32`, ".."],
    ["a parent step that ends back inside", `${DOCS}\\a\\..\\b.txt`, ".."],
    ["a current-folder step", `${DOCS}\\.\\b.txt`, ".."],
    ["an 8.3 short name", `${DOCS}\\LONGFO~1\\b.txt`, "8.3"],
    ["an 8.3 short name for the user folder", String.raw`C:\Users\casey\ONEDRI~1\Documents\b.txt`, "8.3"],
    ["another user's folder", String.raw`C:\Users\someone\Documents\b.txt`, "inside your"],
    ["the public folder", String.raw`C:\Users\Public\Documents\b.txt`, "inside your"],
    ["the home folder itself", HOME, "inside your"],
    ["a folder next to Documents with a longer name", `${DOCS}2\\b.txt`, "inside your"],
    ["AppData", String.raw`C:\Users\casey\AppData\Roaming\x`, "AppData"],
    ["AppData placed inside Documents", `${DOCS}\\AppData\\x`, "AppData"],
    ["a drive root", "C:\\", "inside your"],
    ["a bare drive", "C:", "full path"],
    ["another drive's root", "D:\\", "inside your"],
    ["a UNC path", String.raw`\\server\share\Documents\b.txt`, "Network"],
    ["a UNC path to this PC", String.raw`\\localhost\C$\Users\casey\OneDrive\Documents\b.txt`, "Network"],
    ["a device path", String.raw`\\?\C:\Users\casey\OneDrive\Documents\b.txt`, "Network"],
    ["a device namespace path", String.raw`\\.\C:\Users\casey\OneDrive\Documents\b.txt`, "Network"],
    ["a relative path", "Documents\\b.txt", "full path"],
    ["a rooted path without a drive", "\\Users\\casey\\OneDrive\\Documents\\b.txt", "full path"],
    ["a wildcard", `${DOCS}\\*.txt`, "wildcard"],
    ["a question-mark wildcard", `${DOCS}\\b?.txt`, "wildcard"],
    ["an alternate data stream", `${DOCS}\\b.txt:secret`, "colon"],
    ["a name ending in a dot", `${DOCS}\\b.txt.`, "dot or a space"],
    ["a folder name ending in a space", `${DOCS}\\sub \\b.txt`, "dot or a space"],
    ["a doubled separator", `${DOCS}\\\\b.txt`, "empty"],
    ["a device name", `${DOCS}\\con.txt`, "CON"],
    ["another device name", `${DOCS}\\LPT1`, "CON"],
    ["a control character", `${DOCS}\\b\u0007.txt`, "control"],
    ["a pipe", `${DOCS}\\a|b.txt`, "control"],
    ["an over-long path", `${DOCS}\\${"a".repeat(400)}`, "too long"],
    ["an empty path", "", "full path"],
  ];
  for (const [what, p, word] of refusals) {
    it(`refuses ${what}`, () => {
      const r = userPath(p, folders, { root: "allow" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain(word);
    });
  }

  it("acts on the path it checked: rebuilt from the matched folder, not the raw text (Kelvin sign lowercases to k)", () => {
    const kai: UserFolders = { ...folders, downloads: String.raw`C:\Users\kai\Downloads` };
    const kelvin = String.fromCharCode(0x212a);
    const r = userPath(`C:\\Users\\${kelvin}ai\\Downloads\\x.txt`, kai);
    expect(r).toEqual({ ok: true, at: { path: String.raw`C:\Users\kai\Downloads\x.txt`, root: kai.downloads, folder: "downloads", parts: ["x.txt"] } });
  });

  it("refuses what is not text", () => {
    expect(userPath(5, folders).ok).toBe(false);
    expect(userPath(null, folders).ok).toBe(false);
  });

  it("never echoes the path back (the model has it; the reason may be shown)", () => {
    const r = userPath(String.raw`C:\Users\someone\Documents\secret-plans.txt`, folders);
    expect(!r.ok && r.reason).not.toContain("secret");
  });
});

describe("folderName: one new name, no path", () => {
  it("accepts a plain name", () => {
    expect(folderName("Trip photos 2026")).toEqual({ ok: true, name: "Trip photos 2026" });
    expect(folderName("  Notes ")).toEqual({ ok: true, name: "Notes" });
  });

  for (const bad of ["", "a\\b", "a/b", "..", ".", "con", "x.", "x .", "a*b", "a:b", "PROGRA~1", "AppData", "a".repeat(121), "tab\there"]) {
    it(`refuses ${JSON.stringify(bad).slice(0, 30)}`, () => {
      expect(folderName(bad).ok).toBe(false);
    });
  }
});

describe("insideOrSame", () => {
  it("is true for the same path or one below it, by whole parts and whatever the case", () => {
    expect(insideOrSame(`${DOCS}\\a`, `${DOCS}\\a`)).toBe(true);
    expect(insideOrSame(`${DOCS}\\A\\b`, `${DOCS}\\a`)).toBe(true);
    expect(insideOrSame(`${DOCS}\\ab`, `${DOCS}\\a`)).toBe(false);
    expect(insideOrSame(`${DOCS}`, `${DOCS}\\a`)).toBe(false);
  });
});

// Eval 2026-11-29 (m-shot-school): move_file got "Pictures\Screenshots\..." and "school\...", was told only "give the
// full path", and then guessed C:\Users\owner\school. The refusal now names the full path it most likely means.
describe("relativePathReason: a path without its drive, refused with the full path to use", () => {
  const none = {};
  it("is null for a full path, a network path or no text", () => {
    expect(relativePathReason(`${DOCS}\notes.txt`, folders, none)).toBeNull();
    expect(relativePathReason(String.raw`\server\share\x`, folders, none)).toBeNull();
    expect(relativePathReason(3, folders, none)).toBeNull();
  });

  it("names the full path when the first part is one of the folders, whatever the case or slashes", () => {
    for (const raw of [String.raw`Pictures\Screenshots\shot.png`, "pictures/Screenshots/shot.png"]) {
      expect(relativePathReason(raw, folders, none), raw).toBe(String.raw`"${raw}" is not a full path. Inside your folders that is ${folders.pictures}\Screenshots\shot.png: call again with that full path.`);
    }
  });

  it("names the full path when the first part is a folder directly inside exactly one of them", () => {
    expect(relativePathReason(String.raw`school\shot.png`, folders, { desktop: ["School", "games"] })).toBe(String.raw`"school\shot.png" is not a full path. Inside your folders that is ${folders.desktop}\School\shot.png: call again with that full path.`);
  });

  it("lists both when two folders hold one by that name, and says how to find it when none does", () => {
    const two = relativePathReason(String.raw`school\a.txt`, folders, { desktop: ["school"], documents: ["School"] });
    expect(two).toContain(String.raw`${folders.desktop}\school\a.txt or ${folders.documents}\School\a.txt`);
    expect(two).toMatch(/^Give the full path/);
    expect(relativePathReason(String.raw`nowhere\a.txt`, folders, { desktop: ["school"] })).toMatch(/^Give the full path.*find_files or list_folder gives full paths\.$/);
  });

  it("never suggests a path the path rule would refuse", () => {
    expect(relativePathReason(String.raw`Pictures\..\..\Windows\x.dll`, folders, none)).toMatch(/^Give the full path/);
  });
});
