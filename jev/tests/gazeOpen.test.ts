import { describe, expect, it } from "vitest";
import { openDesktopItem } from "../src/core/gaze/open";
import type { Command } from "../src/core/launch";

describe("openDesktopItem", () => {
  const createMocks = () => {
    const calls = { openPath: [] as string[], run: [] as Command[] };
    const deps = {
      openPath: async (p: string) => {
        calls.openPath.push(p);
        return ""; // "" means success
      },
      run: (cmd: Command) => {
        calls.run.push(cmd);
      },
    };
    return { calls, deps };
  };

  describe("filesystem paths", () => {
    it("calls openPath for a .lnk file", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("C:\\Users\\user\\Desktop\\Riot Client.lnk", deps);
      expect(result).toEqual({ ok: true });
      expect(calls.openPath).toEqual(["C:\\Users\\user\\Desktop\\Riot Client.lnk"]);
      expect(calls.run).toEqual([]);
    });

    it("calls openPath for a .url file", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("C:\\Users\\user\\Desktop\\Splitgate (Beta).url", deps);
      expect(result).toEqual({ ok: true });
      expect(calls.openPath).toEqual(["C:\\Users\\user\\Desktop\\Splitgate (Beta).url"]);
      expect(calls.run).toEqual([]);
    });

    it("calls openPath for a folder", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("C:\\Users\\user\\Desktop", deps);
      expect(result).toEqual({ ok: true });
      expect(calls.openPath).toEqual(["C:\\Users\\user\\Desktop"]);
      expect(calls.run).toEqual([]);
    });

    it("calls openPath for a plain file path", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("C:\\Program Files\\app.exe", deps);
      expect(result).toEqual({ ok: true });
      expect(calls.openPath).toEqual(["C:\\Program Files\\app.exe"]);
      expect(calls.run).toEqual([]);
    });

    it("calls openPath for a UNC path", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("\\\\server\\share\\folder", deps);
      expect(result).toEqual({ ok: true });
      expect(calls.openPath).toEqual(["\\\\server\\share\\folder"]);
      expect(calls.run).toEqual([]);
    });
  });

  describe("virtual items with ::{GUID}", () => {
    it("calls run with explorer.exe and shell:::{GUID} for Recycle Bin", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("::{645FF040-5081-101B-9F08-00AA002F954E}", deps);
      expect(result).toEqual({ ok: true });
      expect(calls.run).toEqual([
        { file: "explorer.exe", args: ["shell:::{645FF040-5081-101B-9F08-00AA002F954E}"] },
      ]);
      expect(calls.openPath).toEqual([]);
    });

    it("calls run for a nested GUID path", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("::{26EE0668-A00A-44D7-9371-BEB064C98683}\\::{645FF040-5081-101B-9F08-00AA002F954E}", deps);
      expect(result).toEqual({ ok: true });
      expect(calls.run).toEqual([
        { file: "explorer.exe", args: ["shell:::{26EE0668-A00A-44D7-9371-BEB064C98683}\\::{645FF040-5081-101B-9F08-00AA002F954E}"] },
      ]);
      expect(calls.openPath).toEqual([]);
    });

    it("refuses ::not-a-guid without calling anything", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("::not-a-guid", deps);
      expect(result).toEqual({ ok: false, error: expect.any(String) });
      expect(calls.run).toEqual([]);
      expect(calls.openPath).toEqual([]);
    });

    it("refuses ::{GUID}; calc style junk without calling anything", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("::{645FF040-5081-101B-9F08-00AA002F954E}; calc", deps);
      expect(result).toEqual({ ok: false, error: expect.any(String) });
      expect(calls.run).toEqual([]);
      expect(calls.openPath).toEqual([]);
    });

    it("refuses a path starting with :: that doesn't match GUID pattern", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("::invalid", deps);
      expect(result).toEqual({ ok: false, error: expect.any(String) });
      expect(calls.run).toEqual([]);
      expect(calls.openPath).toEqual([]);
    });
  });

  describe("openPath error handling", () => {
    it("returns failure when openPath resolves with an error message", async () => {
      const { calls, deps } = createMocks();
      deps.openPath = async (p: string) => {
        calls.openPath.push(p);
        return "Access is denied";
      };
      const result = await openDesktopItem("C:\\Users\\user\\Desktop\\file.txt", deps);
      expect(result).toEqual({ ok: false, error: "Access is denied" });
      expect(calls.openPath).toEqual(["C:\\Users\\user\\Desktop\\file.txt"]);
    });

    it("returns failure when openPath rejects", async () => {
      const { calls, deps } = createMocks();
      deps.openPath = async (p: string) => {
        calls.openPath.push(p);
        throw new Error("Permission denied");
      };
      const result = await openDesktopItem("C:\\Users\\user\\Desktop\\file.txt", deps);
      expect(result).toEqual({ ok: false, error: expect.any(String) });
      expect(calls.openPath).toEqual(["C:\\Users\\user\\Desktop\\file.txt"]);
    });
  });

  describe("run error handling", () => {
    it("returns failure when run throws", async () => {
      const { calls, deps } = createMocks();
      deps.run = (cmd: Command) => {
        calls.run.push(cmd);
        throw new Error("Spawn failed");
      };
      const result = await openDesktopItem("::{645FF040-5081-101B-9F08-00AA002F954E}", deps);
      expect(result).toEqual({ ok: false, error: expect.any(String) });
      expect(calls.run).toEqual([{ file: "explorer.exe", args: ["shell:::{645FF040-5081-101B-9F08-00AA002F954E}"] }]);
    });
  });

  describe("invalid paths", () => {
    it("refuses empty string without calling anything", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("", deps);
      expect(result).toEqual({ ok: false, error: expect.any(String) });
      expect(calls.run).toEqual([]);
      expect(calls.openPath).toEqual([]);
    });

    it("refuses relative paths without calling anything", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("relative\\file.txt", deps);
      expect(result).toEqual({ ok: false, error: expect.any(String) });
      expect(calls.run).toEqual([]);
      expect(calls.openPath).toEqual([]);
    });

    it("refuses paths that don't start with a drive letter or :: or UNC path", async () => {
      const { calls, deps } = createMocks();
      const result = await openDesktopItem("C:file.txt", deps);
      expect(result).toEqual({ ok: false, error: expect.any(String) });
      expect(calls.run).toEqual([]);
      expect(calls.openPath).toEqual([]);
    });
  });
});
