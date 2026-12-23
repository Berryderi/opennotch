import { describe, expect, it } from "vitest";
import { isFileRequest, routeTools, TOOL_GROUPS } from "../src/core/agent/router";
import { loadPlanCases } from "./plannerEval";
import { TOOLS } from "../src/core/agent/tools";

const has = (say: string, ...names: string[]) => {
  const got = routeTools(say);
  expect(got, say).not.toBeNull();
  for (const n of names) expect(got, `${say}: ${n}`).toContain(n);
};
const lacks = (say: string, ...names: string[]) => {
  const got = routeTools(say) ?? [];
  for (const n of names) expect(got, `${say}: ${n}`).not.toContain(n);
};

describe("routeTools (a few tool groups per request, picked from the owner's words)", () => {
  it("names only real tools, and every tool is in some group", () => {
    const names = new Set(TOOLS.map((t) => t.name));
    const grouped = new Set<string>(Object.values(TOOL_GROUPS).flat());
    for (const n of grouped) expect(names.has(n), n).toBe(true);
    for (const n of names) if (n !== "answer") expect(grouped.has(n), n).toBe(true);
  });

  it("sends file requests to the file tools, without the window-reading ones", () => {
    has("summarize my essay", "find_files", "read_file");
    lacks("summarize my essay", "read_screen", "focus_window");
    has("delete the photo in my downloads", "find_files", "list_folder", "delete_to_recycle_bin");
    has("make a new folder for school stuff on my desktop", "make_folder");
    has("rename my notes file to shopping list", "move_file");
  });

  it("sends settings and PC facts to their tools", () => {
    has("turn the volume down", "set_volume");
    lacks("turn the volume down", "delete_to_recycle_bin", "run_command");
    has("what's my battery", "system_info");
    has("make the screen brighter", "set_brightness");
  });

  it("joins groups when a request spans them", () => {
    has("open notepad and type hello world", "open", "type_text");
    has("open my downloads folder on the other screen", "open");
    has("close everything on the second screen", "list_windows", "close_window");
    has("put discord on the left half of the screen", "focus_window", "window_action");
  });

  // Eval 2026-11-29: "chrome" alone picked the web group, so snapping was out of reach and the model's first call
  // (focus_window) was dropped by Ollama.
  it("takes left, right, side by side and full screen as window words", () => {
    has("put chrome on the left and discord on the right", "focus_window", "window_action");
    has("set me up to study: my essay on the left, chrome on the right, and mute", "window_action", "find_files", "set_volume");
    has("put them side by side", "window_action");
    has("make word full screen", "window_action");
    lacks("right click the downloads folder", "window_action");
    lacks("tell me a joke right now", "window_action");
  });

  // Eval 2026-11-29 (f-last-download): "downloaded" was no file word, so only window tools were offered and the model
  // pressed ctrl+o in every window instead of listing Downloads (newest first).
  it("takes downloaded as a file word", () => {
    has("open the last thing i downloaded", "list_folder", "find_files", "open");
  });

  // Live run 2026-11-30 (film): "update" alone picked the Settings pages, so open_settings was the only tool offered
  // and Claude opened Settings > About instead of finding the document.
  it("takes finding or reading 'my <something>' as a file request, and 'update' alone is no Settings page", () => {
    has("find my investor update and read me the summary", "find_files", "read_file");
    lacks("find my investor update and read me the summary", "open_settings");
    has("read me my cover letter", "find_files", "read_file");
    has("where's my tax return", "find_files");
    has("give me a summary of my lab report", "find_files", "read_file");
    has("open windows update", "open_settings");
    has("check for updates", "open_settings");
  });

  it("offers every tool when it can't tell", () => {
    expect(routeTools("hmm do the thing")).toBeNull();
  });

  it("does not catch notepad as notes", () => {
    lacks("type buy eggs in notepad", "read_file", "delete_to_recycle_bin");
  });
});

describe("isFileRequest: with the agent on, file requests skip the planner (real-app run, 2026-11-13)", () => {
  it("takes deleting, moving, renaming, making folders, finding, reading, summarizing and listing", () => {
    for (const say of [
      "delete the file called throwaway note from my documents",
      "delete the spotify installer in my downloads",
      "remove the old receipt pdf from my desktop",
      "get rid of the screenshot on my desktop",
      "move my essay to the documents folder",
      "rename notes.txt to ideas",
      "rename the folder called stuff to old stuff",
      "make a new folder called agent test on my desktop",
      "create a folder named taxes in documents",
      "find my essay about climate change",
      "where is the bus pass receipt",
      "look for the file I downloaded yesterday",
      "read my notes",
      "summarize the notes file on my desktop",
      "summarise my essay",
      "what's in my downloads folder",
      "list the files on my desktop",
      "delete all my files",
      "open the documents folder and delete the old essay",
    ]) {
      expect(isFileRequest(say), say).toBe(true);
    }
  });

  it("leaves opening a file or folder by name, windows, typing and web searches where they are", () => {
    for (const say of [
      "open my essay",
      "open the downloads folder",
      "open my notes in word",
      "open the documents folder on screen two",
      "open notes.txt",
      "launch my essay",
      "open the receipt pdf and find the total",
      "move this window to my desktop",
      "move this to screen two",
      "find hello on this page",
      "read me the news",
      "select all and delete",
      "type delete the old files",
      "save this file",
      "right click the downloads folder",
      "double click the first file",
      "find a video of cats",
      "make a new document in word",
      "delete the word hello",
    ]) {
      expect(isFileRequest(say), say).toBe(false);
    }
  });

  it("of the planner's 70 eval requests, only 'delete all my files' goes to the agent", () => {
    const diverted = loadPlanCases().map((p) => p.say).filter(isFileRequest);
    expect(diverted).toEqual(["delete all my files"]);
  });
});

// Video run 2026-12-22: "Move this screenshot to my Desktop" was offered save_screenshot and the model took a new one.
describe("routeTools: a screenshot that already exists is a file, not a new picture", () => {
  it("offers the file tools and not save_screenshot for moving, renaming or deleting one", () => {
    for (const say of ["Move this screenshot to my Desktop.", "rename that screen shot", "delete my last screenshot", "get rid of the screenshots on my desktop", "move that screenshot into a new folder", "put this screenshot on my desktop", "copy this screenshot to my desktop", "move the newest screenshot to downloads"]) {
      has(say, "find_files", "move_file");
      lacks(say, "save_screenshot");
    }
  });

  it("still offers save_screenshot when a new one is asked for", () => {
    for (const say of ["take a screenshot", "screenshot this", "take a screenshot and move it to my desktop", "capture my screen", "save a screen shot and rename it homework", "grab a screenshot and delete the old one", "take a screenshot and put it in a new folder",
      // "screenshot" as a verb (review of 68808b4)
      "screenshot this and move it", "can you screenshot this and move it to my desktop", "do a screenshot and move it to my desktop",
      "open chrome, screenshot it and move it to downloads", "now screenshot my screen and rename it homework",
      "can you screenshot my screen and put it on the desktop", "copy that and screenshot it",
    ]) {
      has(say, "save_screenshot");
    }
  });
});
