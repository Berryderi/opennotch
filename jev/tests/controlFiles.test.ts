import { describe, expect, it } from "vitest";
import { fileLabel, fileQueryWords, openablePath } from "../src/core/control/files";

describe("fileQueryWords", () => {
  it("keeps the naming words and drops filler", () => {
    expect(fileQueryWords("my english essay")).toEqual(["english", "essay"]);
    expect(fileQueryWords("the budget spreadsheet file")).toEqual(["budget", "spreadsheet"]);
    expect(fileQueryWords("my projects folder")).toEqual(["projects"]);
    expect(fileQueryWords("Report 2026")).toEqual(["report", "2026"]);
  });

  it("drops a trailing 'in/with/using <app>': the file opens with its default app", () => {
    expect(fileQueryWords("my english essay in word")).toEqual(["english", "essay"]);
    expect(fileQueryWords("the budget with excel")).toEqual(["budget"]);
    expect(fileQueryWords("Holiday photos, using Photos.")).toEqual(["holiday", "photos"]);
    // Only one trailing word, and only after something to search for.
    expect(fileQueryWords("essay in word online")).toEqual(["essay", "in", "word", "online"]);
    expect(fileQueryWords("in word")).toEqual(["in", "word"]);
    expect(fileQueryWords("my file in word")).toBeNull();
  });

  it("is null when nothing searchable is left, or the request is too long to be a name", () => {
    expect(fileQueryWords("my file")).toBeNull();
    expect(fileQueryWords("a")).toBeNull();
    expect(fileQueryWords("one two three four five six")).toBeNull();
  });

  it("only ever passes plain letters and digits on (the words go into a search query)", () => {
    expect(fileQueryWords("essay' OR 1=1 --")).toEqual(["essay", "or"]);
    expect(fileQueryWords("ré*sumé\"")).toEqual(["r", "sum"].filter((w) => w.length >= 2));
    for (const w of fileQueryWords("x'y\"z* a_b c%d e\\f") ?? []) expect(w).toMatch(/^[a-z0-9]{2,30}$/);
  });
});

describe("openablePath", () => {
  it("opens folders and document, media and text types", () => {
    expect(openablePath("C:\\Users\\a\\Documents", true)).toBe(true);
    for (const p of ["C:\\a\\Essay.docx", "C:\\a\\b.PDF", "C:\\a\\notes.txt", "D:\\x\\song.mp3", "C:\\a\\pic.jpg", "C:\\a\\sheet.xlsx", "C:\\a\\deck.pptx", "C:\\a\\clip.mp4"]) {
      expect(openablePath(p, false), p).toBe(true);
    }
  });

  it("never opens programs, scripts, shortcuts or anything not on the list", () => {
    for (const p of ["C:\\a\\setup.exe", "C:\\a\\run.bat", "C:\\a\\x.cmd", "C:\\a\\x.ps1", "C:\\a\\x.vbs", "C:\\a\\x.js", "C:\\a\\x.msi", "C:\\a\\x.lnk", "C:\\a\\x.scr", "C:\\a\\x.hta", "C:\\a\\x.url", "C:\\a\\noext", "C:\\a\\x.docm", "C:\\a\\x.xlsm"]) {
      expect(openablePath(p, false), p).toBe(false);
    }
  });

  it("refuses names Windows would read differently, network paths and alternate streams", () => {
    for (const p of ["C:\\a\\essay.docx.exe", "C:\\a\\virus.exe.", "C:\\a\\x.pdf ", "\\\\server\\share\\a.pdf", "C:\\a\\x.pdf:evil.exe", "relative\\a.pdf", "C:\\a\\..\\b.pdf"]) {
      expect(openablePath(p, false), p).toBe(false);
    }
    expect(openablePath("\\\\server\\share", true)).toBe(false);
  });
});

describe("fileLabel", () => {
  it("is the name and the folder it is in", () => {
    expect(fileLabel("C:\\Users\\a\\Documents\\English essay.docx")).toBe("English essay.docx (Documents)");
    expect(fileLabel("D:\\dev\\projects")).toBe("projects (dev)");
  });

  it("is kept short", () => {
    expect(fileLabel(`C:\\a\\${"x".repeat(100)}.pdf`).length).toBeLessThanOrEqual(60);
  });
});
