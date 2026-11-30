import { describe, expect, it } from "vitest";
import { folderNameProblem, formatFolder, KNOWN_FOLDERS, knownFolder, listTarget, MAX_FOLDER_ITEMS } from "../src/core/agent/folders";
import { checkArgs } from "../src/core/agent/readTools";
import { needsConfirm, toolByName } from "../src/core/agent/tools";

describe("list_folder and make_folder in the tool list", () => {
  it("list_folder is a read tool taking one folder; make_folder is undoable, taking a name and a known place", () => {
    const list = toolByName("list_folder")!;
    const make = toolByName("make_folder")!;
    expect(list.risk).toBe("read");
    expect(make.risk).toBe("undoable");
    expect(needsConfirm("make_folder")).toBe(false);
    expect(list.params.required).toEqual(["folder"]);
    expect(make.params.required.sort()).toEqual(["name", "place"]);
    expect(make.params.properties.place).toMatchObject({ enum: [...KNOWN_FOLDERS] });
    expect(checkArgs(make, { name: "School", place: "desktop" }).ok).toBe(true);
    expect(checkArgs(make, { name: "School", place: "C:\\Windows" }).ok).toBe(false);
    expect(checkArgs(make, { name: "", place: "desktop" }).ok).toBe(false);
    expect(checkArgs(list, { folder: " " }).ok).toBe(false);
  });

  it("list_folder's description says it lists only inside the six user folders (the app's runner refuses the rest)", () => {
    expect(toolByName("list_folder")!.description).toMatch(/only inside/i);
  });
});

describe("knownFolder and listTarget", () => {
  it("knows the six user folders by name, in any case, with or without 'my'", () => {
    expect(KNOWN_FOLDERS).toEqual(["desktop", "downloads", "documents", "pictures", "music", "videos"]);
    expect(knownFolder("Downloads")).toBe("downloads");
    expect(knownFolder("my documents")).toBe("documents");
    expect(knownFolder(" Desktop ")).toBe("desktop");
    expect(knownFolder("system32")).toBeNull();
  });

  it("takes a known folder or a full local path from find_files, never AppData, a network path or ..", () => {
    expect(listTarget("downloads")).toEqual({ ok: true, known: "downloads" });
    expect(listTarget("C:\\Users\\owner\\Documents\\School")).toEqual({ ok: true, path: "C:\\Users\\owner\\Documents\\School" });
    for (const bad of [
      "C:\\Users\\owner\\AppData\\Roaming", "\\\\server\\share", "C:\\Users\\owner\\..\\other", "School", "C:\\Users\\owner\\x:stream",
      "C:\\Users\\owner\\AppData", "C:/Users/owner/AppData/Roaming", "C:\\Users\\owner/AppData", "C:\\Users\\owner\\APPDAT~1\\Roaming",
      "C:\\Users\\owner\\.\\AppData", "C:\\Users\\owner\\appdata.\\Roaming", "C:\\Users\\OWNER~1",
    ]) {
      expect(listTarget(bad).ok, bad).toBe(false);
    }
  });
});

describe("folderNameProblem (a new folder's name)", () => {
  it("accepts plain names", () => {
    for (const n of ["School", "school stuff", "Trip 2026", "Mom's photos", "notes (old)"]) expect(folderNameProblem(n), n).toBeNull();
  });

  it("refuses what Windows refuses or what would land somewhere else", () => {
    for (const n of ["", " ", "a\\b", "a/b", "..", ".", "a:b", "what?", "x*", "a<b", 'say "hi"', "a|b", "name.", "name ", "CON", "nul", "com1", "LPT9.txt", "a\nb", "x".repeat(101)]) {
      expect(folderNameProblem(n), JSON.stringify(n)).not.toBeNull();
    }
  });
});

describe("formatFolder", () => {
  it("lists names, folders marked, newest first, under the folder's full path; says when it is empty", () => {
    expect(formatFolder("C:\\Users\\owner\\Downloads", [])).toBe("C:\\Users\\owner\\Downloads is empty.");
    const text = formatFolder("C:\\Users\\owner\\Downloads", [
      { name: "old.txt", folder: false, modified: "2026-01-01" },
      { name: "Trip", folder: true, modified: "2026-11-01" },
    ]);
    // The path is in the header so the model can give delete or move a full path (run B guessed C:\Users\Public\Downloads).
    // "(newest)" on the first (eval 2026-11-29, f-last-download: "the last thing I downloaded" opened the third item).
    expect(text).toBe(["2 items in C:\\Users\\owner\\Downloads (a file's full path is this folder, a backslash and its name), newest first:", "Trip (folder, newest)", "old.txt"].join("\n"));
    expect(formatFolder("C:\\x", [{ name: "only.txt", folder: false, modified: "2026-01-01" }])).toBe("1 item in C:\\x (a file's full path is this folder, a backslash and its name), newest first:\nonly.txt (newest)");
  });

  it("lists at most a fixed number and says how many more; names stay on one line", () => {
    const many = Array.from({ length: MAX_FOLDER_ITEMS + 3 }, (_, i) => ({ name: `f${i}\nx`, folder: false, modified: "2026-01-01" }));
    const text = formatFolder("Desktop", many);
    expect(text.split("\n").length).toBe(MAX_FOLDER_ITEMS + 2);
    expect(text).toContain("… and 3 more");
    expect(text).not.toContain("\nx");
  });
});
