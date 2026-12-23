import { describe, expect, it } from "vitest";
import { steamRoots } from "../src/core/catalog/steam";

describe("games on Linux", () => {
  it("knows where Steam keeps its files", () => {
    expect(steamRoots("linux", {}, "/home/u")).toEqual([
      "/home/u/.steam/steam",
      "/home/u/.local/share/Steam",
      "/home/u/.var/app/com.valvesoftware.Steam/.local/share/Steam",
    ]);
    expect(steamRoots("win32", { "ProgramFiles(x86)": "C:\\Program Files (x86)" }, "C:\\Users\\u")).toEqual(["C:\\Program Files (x86)\\Steam"]);
  });
});
