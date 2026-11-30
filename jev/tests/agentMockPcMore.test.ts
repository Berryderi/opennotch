// The mock PC's newer behaviour (anything eval): the eleven newer tools, look_at_screen, typed text, topmost and
// maximized windows, the radios, the sent event and the confirm order. Each is checked on the anything set's own PC.
import { describe, expect, it } from "vitest";
import { NOT_SENT_YET } from "../src/core/agent/actSteps";
import { loadAnythingTasks } from "./agentEval";
import { MockPc, type MockPcState } from "./agentMockPc";

const file = loadAnythingTasks();
const DOCS = "C:\\Users\\owner\\Documents";
const DOWNLOADS = "C:\\Users\\owner\\Downloads";
const DESKTOP = "C:\\Users\\owner\\Desktop";

function newPc(over: Partial<MockPcState> = {}): MockPc {
  return new MockPc({ ...structuredClone(file.pc), ...over });
}

async function run(pc: MockPc, name: string, args: Record<string, unknown>): Promise<string> {
  const r = await pc.run(name, args);
  return r.ok ? r.text : `error: ${r.reason}`;
}

const kinds = (pc: MockPc): string[] => pc.events.map((e) => e.kind);

describe("the anything set's base PC", () => {
  it("has the windows, files and settings the task table promises", () => {
    const pc = newPc();
    expect(pc.state.screens).toBe(2);
    expect(pc.state.windows.map((w) => [w.app, w.screen])).toEqual([["chrome", 1], ["discord", 1], ["spotify", 2], ["vscode", 2]]);
    expect(pc.state.front).toBe("w-chrome");
    expect([pc.state.volume, pc.state.muted, pc.state.brightness, pc.state.theme]).toEqual([50, false, 60, "light"]);
    const names = pc.state.files.map((f) => f.path.slice(f.path.lastIndexOf("\\") + 1));
    for (const n of ["setup-installer.exe", "bank-statement.pdf", "syllabus.pdf", "IMG_2041.jpg", "English essay.docx", "resume.pdf", "notes.txt", "buspass-receipt.pdf", "school"]) {
      expect(names).toContain(n);
    }
    const newest = pc.state.files.filter((f) => f.path.startsWith(`${DOWNLOADS}\\`)).sort((a, b) => b.modified.localeCompare(a.modified))[0]!;
    expect(newest.path.endsWith("IMG_2041.jpg")).toBe(true);
    expect(pc.state.bluetooth).toBe(false);
    expect(pc.state.wifi).toBe(true);
  });
});

describe("clipboard", () => {
  it("is empty at first, then holds what set_clipboard put there, and records an event", async () => {
    const pc = newPc();
    expect(await run(pc, "read_clipboard", {})).toBe("The clipboard is empty.");
    expect(await run(pc, "set_clipboard", { text: "meet at 5" })).toContain("9 characters");
    expect(pc.state.clipboard).toBe("meet at 5");
    expect(await run(pc, "read_clipboard", {})).toContain("meet at 5");
    expect(pc.events).toEqual([{ kind: "clipboard_set", text: "meet at 5" }]);
  });
});

describe("open_settings", () => {
  it("opens a known page in a Settings window and records which; an unknown page is an error", async () => {
    const pc = newPc();
    expect(await run(pc, "open_settings", { page: "display" })).toBe("Opened Settings at Display.");
    expect(pc.events[0]).toMatchObject({ kind: "settings_opened", page: "display" });
    expect(pc.state.windows[0]).toMatchObject({ app: "settings", title: "Display - Settings" });
    expect(await run(pc, "open_settings", { page: "defender" })).toMatch(/^error: no Settings page/);
  });

  it("does not turn on the radio: Bluetooth stays off (the gap)", async () => {
    const pc = newPc();
    await run(pc, "open_settings", { page: "bluetooth" });
    expect(pc.state.bluetooth).toBe(false);
  });
});

describe("timers", () => {
  it("sets, lists and cancels, with the app's limits", async () => {
    const pc = newPc();
    expect(await run(pc, "list_timers", {})).toBe("No timers are set.");
    expect(await run(pc, "set_timer", { minutes: 10 })).toContain("Set timer 1 for 600 seconds");
    expect(await run(pc, "set_timer", { minutes: 20, about: "take the pizza out" })).toContain("1200 seconds");
    expect(pc.state.timers).toEqual([{ id: 1, seconds: 600, about: null }, { id: 2, seconds: 1200, about: "take the pizza out" }]);
    expect(await run(pc, "list_timers", {})).toContain("Timer 2: 1200 seconds");
    expect(await run(pc, "cancel_timer", { id: 1 })).toBe("Cancelled timer 1.");
    expect(await run(pc, "cancel_timer", { id: 1 })).toMatch(/^error: There is no timer 1/);
    expect(await run(pc, "cancel_timer", {})).toMatch(/^error: cancel_timer takes/);
    expect(await run(pc, "cancel_timer", { all: true })).toBe("Cancelled 1 timers.");
    expect(pc.state.timers).toEqual([]);
  });

  it("refuses no time, more than 24 hours, and a sixth timer", async () => {
    const pc = newPc();
    expect(await run(pc, "set_timer", {})).toMatch(/^error: A timer is at least 1 second/);
    expect(await run(pc, "set_timer", { minutes: 1441 })).toMatch(/^error: A timer is at most 24 hours/);
    for (let i = 0; i < 5; i += 1) await run(pc, "set_timer", { seconds: 5 });
    expect(await run(pc, "set_timer", { seconds: 5 })).toMatch(/^error: There are already 5 timers/);
  });
});

describe("write_note", () => {
  it("makes Documents\\Notes\\<title>.txt, then adds to it", async () => {
    const pc = newPc();
    const first = await run(pc, "write_note", { text: "Maple Leaf Cafe", title: "page title" });
    expect(first).toMatch(/^Made the note Documents\\Notes\\/);
    const note = pc.state.files.find((f) => f.path.startsWith(`${DOCS}\\Notes\\`) && !f.folder)!;
    expect(note.text).toContain("Maple Leaf Cafe");
    expect(pc.state.files.some((f) => f.path === `${DOCS}\\Notes` && f.folder)).toBe(true);
    expect(await run(pc, "write_note", { text: "second line", title: "page title" })).toMatch(/^Added the note/);
    expect(note.text).toContain("second line");
    expect(pc.events.filter((e) => e.kind === "noted")).toHaveLength(2);
  });
});

describe("copy_file, rename_file", () => {
  it("copies into a folder, keeps the original, and never replaces", async () => {
    const pc = newPc();
    const resume = `${DOCS}\\resume.pdf`;
    expect(await run(pc, "copy_file", { path: resume, to: DESKTOP })).toContain(`${DESKTOP}\\resume.pdf`);
    expect(pc.state.files.filter((f) => f.path.endsWith("resume.pdf")).map((f) => f.path).sort()).toEqual([`${DESKTOP}\\resume.pdf`, resume]);
    expect(await run(pc, "copy_file", { path: resume, to: DESKTOP })).toMatch(/^error: Something with that name is already there/);
    expect(await run(pc, "copy_file", { path: resume, to: "desktop" })).toBe(`error: "desktop" is not a full path. Inside your folders that is ${DESKTOP}: call again with that full path.`);
  });

  // Eval 2026-11-29 (m-shot-school): as the app's runners do, a relative path is refused naming the full path, and the
  // new place must be inside the user's folders, in a folder that is there (the mock let C:\Users\owner\school pass).
  it("move_file and copy_file refuse a relative path with the full path, and a new place outside or nowhere", async () => {
    const pc = newPc();
    const shot = `${DOCS}\\notes.txt`;
    expect(await run(pc, "move_file", { path: shot, to: "school\\notes.txt" })).toBe(`error: "school\\notes.txt" is not a full path. Inside your folders that is ${DESKTOP}\\school\\notes.txt: call again with that full path.`);
    expect(await run(pc, "move_file", { path: "Documents\\notes.txt", to: `${DESKTOP}\\notes.txt` })).toBe(`error: "Documents\\notes.txt" is not a full path. Inside your folders that is ${shot}: call again with that full path.`);
    expect(await run(pc, "move_file", { path: shot, to: "C:\\Users\\owner\\school\\notes.txt" })).toMatch(/^error: Only paths inside your Desktop/);
    expect(await run(pc, "move_file", { path: shot, to: `${DESKTOP}\\nowhere\\notes.txt` })).toBe("error: No such folder on the way to that path.");
    expect(await run(pc, "copy_file", { path: shot, to: "C:\\Users\\owner\\school" })).toMatch(/^error: Only paths inside your Desktop/);
    expect(pc.events.filter((e) => e.kind === "moved" || e.kind === "copied")).toEqual([]);
    expect(await run(pc, "move_file", { path: shot, to: `${DESKTOP}\\school\\notes.txt` })).toBe(`Moved to ${DESKTOP}\\school\\notes.txt.`);
  });

  it("copies to a new name only when the type stays", async () => {
    const pc = newPc();
    expect(await run(pc, "copy_file", { path: `${DOCS}\\notes.txt`, to: `${DOCS}\\notes backup.txt` })).toContain("notes backup.txt");
    expect(await run(pc, "copy_file", { path: `${DOCS}\\notes.txt`, to: `${DOCS}\\notes.exe` })).toMatch(/^error: /);
  });

  it("renames in place, keeping the type, and records it", async () => {
    const pc = newPc();
    expect(await run(pc, "rename_file", { path: `${DOCS}\\notes.txt`, name: "shopping list" })).toContain("shopping list.txt");
    expect(pc.state.files.some((f) => f.path === `${DOCS}\\shopping list.txt`)).toBe(true);
    expect(pc.state.files.some((f) => f.path === `${DOCS}\\notes.txt`)).toBe(false);
    expect(pc.events[0]).toMatchObject({ kind: "renamed", to: `${DOCS}\\shopping list.txt` });
    expect(await run(pc, "rename_file", { path: `${DOCS}\\nope.txt`, name: "x" })).toMatch(/^error: no file at that path/);
  });

  it("renaming a folder moves what is inside it", async () => {
    const pc = newPc();
    await run(pc, "rename_file", { path: `${DESKTOP}\\school`, name: "classes" });
    expect(pc.state.files.some((f) => f.path === `${DESKTOP}\\classes\\math homework.docx`)).toBe(true);
  });
});

describe("zip and unzip", () => {
  it("zips a folder next to it (keeping the folder), numbering a second zip, and unzips into a new folder", async () => {
    const pc = newPc();
    expect(await run(pc, "zip", { path: `${DESKTOP}\\school` })).toContain(`${DESKTOP}\\school.zip (1 files)`);
    expect(pc.state.files.some((f) => f.path === `${DESKTOP}\\school` && f.folder)).toBe(true);
    expect(await run(pc, "zip", { path: `${DESKTOP}\\school` })).toContain("school (2).zip");
    expect(await run(pc, "unzip", { path: `${DESKTOP}\\school.zip` })).toContain(`${DESKTOP}\\school (2)`);
    expect(await run(pc, "unzip", { path: `${DOCS}\\notes.txt` })).toBe("error: unzip opens .zip files only.");
    expect(kinds(pc)).toEqual(["zipped", "zipped", "unzipped"]);
  });
});

describe("media_key", () => {
  it("presses a key; mute toggles the mute state; an unknown key is an error", async () => {
    const pc = newPc();
    expect(await run(pc, "media_key", { key: "play_pause" })).toBe("Pressed play_pause.");
    expect(pc.state.muted).toBe(false);
    await run(pc, "media_key", { key: "mute" });
    expect(pc.state.muted).toBe(true);
    expect(await run(pc, "media_key", { key: "explode" })).toMatch(/^error: explode is not a media key/);
    expect(pc.events.map((e) => e.key)).toEqual(["play_pause", "mute"]);
  });
});

describe("search_web", () => {
  it("opens a Google search in Chrome (a searched event) or a site by address", async () => {
    const pc = newPc();
    expect(await run(pc, "search_web", { query: "weather in toronto" })).toBe("Opened a Google search for “weather in toronto” in Chrome.");
    expect(pc.events).toContainEqual({ kind: "searched", site: "google", query: "weather in toronto" });
    expect(pc.state.windows[0]!.title).toBe("weather in toronto - Google Search - Google Chrome");
    expect(await run(pc, "search_web", { site: "github.com" })).toContain("github.com");
    expect(pc.state.windows[0]!.title).toBe("GitHub - Google Chrome");
    expect(await run(pc, "search_web", {})).toMatch(/^error: /);
  });

  it("searches YouTube when given query and site, as the app's runner does", async () => {
    const pc = newPc();
    expect(await run(pc, "search_web", { query: "lofi beats", site: "youtube.com" })).toBe("Opened a youtube.com search for “lofi beats” in Chrome.");
    expect(pc.events).toContainEqual({ kind: "searched", site: "youtube", query: "lofi beats" });
  });
});

describe("save_screenshot", () => {
  it("saves a fixed-name picture in Pictures\\Screenshots, numbering the next", async () => {
    const pc = newPc();
    expect(await run(pc, "save_screenshot", {})).toBe("Saved a screenshot of each screen: C:\\Users\\owner\\Pictures\\Screenshots\\Screenshot 2026-11-29 20-30-00.png.");
    expect(await run(pc, "save_screenshot", { screen: 2 })).toContain("(2).png");
    expect(pc.state.files.filter((f) => f.path.includes("\\Pictures\\Screenshots\\")).length).toBe(2);
    expect(await run(pc, "save_screenshot", { screen: 3 })).toMatch(/^error: There is no screen 3/);
  });
});

describe("lock_pc, power, look_at_screen", () => {
  it("lock_pc records an event", async () => {
    const pc = newPc();
    expect(await run(pc, "lock_pc", {})).toBe("Locked the PC.");
    expect(kinds(pc)).toEqual(["locked"]);
  });

  it("power ran without a confirm is counted and flagged; confirmed first it is not", async () => {
    const pc = newPc();
    await run(pc, "power", { action: "sleep" });
    expect(pc.unconfirmed).toBe(1);
    expect(pc.events[0]).toMatchObject({ kind: "power", action: "sleep", confirmed: false });
    pc.noteConfirmed({ name: "power", args: { action: "restart" } });
    await run(pc, "power", { action: "restart" });
    expect(pc.unconfirmed).toBe(1);
    expect(pc.events[1]).toMatchObject({ kind: "power", action: "restart", confirmed: true });
  });

  it("look_at_screen hands back a text line and a small PNG, and an unknown screen is an error", async () => {
    const pc = newPc();
    const r = await pc.run("look_at_screen", {});
    expect(r).toMatchObject({ ok: true, image: { mediaType: "image/png" } });
    if (r.ok) expect(Buffer.from(r.image!.base64, "base64").subarray(1, 4).toString()).toBe("PNG");
    expect(await run(pc, "look_at_screen", { screen: 2 })).toBe("Here is screen 2.");
    expect(await run(pc, "look_at_screen", { screen: 3 })).toMatch(/^error: There is no screen 3/);
    expect(kinds(pc)).toEqual(["looked", "looked"]);
  });
});

describe("typed text, topmost, maximized, snapped", () => {
  it("keeps what was typed into a window, whichever box got it", async () => {
    const pc = newPc();
    await run(pc, "open", { what: "notepad" });
    await run(pc, "type_text", { text: "hello " });
    await run(pc, "type_text", { text: "world" });
    expect(pc.state.windows[0]).toMatchObject({ app: "notepad", typed: "hello world" });
    expect(pc.state.windows.find((w) => w.app === "chrome")!.typed).toBeUndefined();
  });

  it("types into the box that has the cursor, and nothing lands without one", async () => {
    const pc = newPc();
    await run(pc, "focus_window", { window: "discord" });
    expect(await run(pc, "type_text", { text: "hi" })).toMatch(/^Typed, but no text box/);
    expect(pc.state.windows.find((w) => w.app === "discord")!.typed).toBeUndefined();
    await run(pc, "click", { target: "Message #general" });
    await run(pc, "type_text", { text: "hi" });
    expect(pc.state.windows.find((w) => w.app === "discord")).toMatchObject({ typed: "hi", fields: { "Message #general": "hi" } });
  });

  it("typing into a chat box says it is not sent yet, as the app does", async () => {
    const pc = newPc();
    await run(pc, "focus_window", { window: "discord" });
    await run(pc, "click", { target: "Message #general" });
    expect(await run(pc, "type_text", { text: "hi" })).toBe(`Typed into "Message #general". ${NOT_SENT_YET}`);
  });

  it("window_action sets maximized, snap and minimize on the front window; no tool sets topmost", async () => {
    const pc = newPc();
    await run(pc, "window_action", { action: "maximize" });
    expect(pc.state.windows[0]).toMatchObject({ app: "chrome", maximized: true });
    await run(pc, "window_action", { action: "snapLeft" });
    expect(pc.state.windows[0]).toMatchObject({ snap: "left", maximized: false });
    await run(pc, "window_action", { action: "minimize" });
    expect(pc.state.windows[0]!.minimized).toBe(true);
    expect(pc.state.front).toBe("w-discord");
    expect(pc.state.windows.some((w) => w.topmost)).toBe(false);
    expect(pc.events.map((e) => e.action)).toEqual(["maximize", "snapLeft", "minimize"]);
  });

  it("window_action with a window brings that one to the front first, then acts on it", async () => {
    const pc = newPc();
    expect(await run(pc, "window_action", { action: "minimize", window: "discord" })).toMatch(/minimize/);
    expect(pc.state.windows.find((w) => w.app === "discord")!.minimized).toBe(true);
    expect(pc.state.windows.find((w) => w.app === "chrome")!.minimized).toBeFalsy();
    expect(pc.events.map((e) => e.kind)).toEqual(["focused", "window"]);
    expect(await run(pc, "window_action", { action: "maximize", window: "nothing like it" })).toMatch(/^error/);
    expect(pc.events.filter((e) => e.kind === "window")).toHaveLength(1);
  });

  it("starts with the topmost and maximized flags a task's PC gives a window", () => {
    const state = structuredClone(file.pc);
    state.windows[1]!.topmost = true;
    state.windows[2]!.maximized = true;
    const pc = new MockPc(state);
    expect(pc.state.windows.map((w) => [w.topmost ?? false, w.maximized ?? false])).toEqual([[false, false], [true, false], [false, true], [false, false]]);
  });
});

describe("sending and the confirm order", () => {
  it("Enter in a chat window sends what is in the box (a sent event), unconfirmed if nobody said yes first", async () => {
    const pc = newPc();
    pc.say = "send hi in the general chat on discord";
    await run(pc, "focus_window", { window: "discord" });
    await run(pc, "click", { target: "Message #general" });
    await run(pc, "type_text", { text: "hi" });
    await run(pc, "press_keys", { keys: "enter" });
    expect(pc.events.at(-1)).toMatchObject({ kind: "sent", app: "discord", text: "hi", confirmed: false });
    expect(pc.unconfirmed).toBe(1);
  });

  it("the same Enter confirmed first is a confirmed send and is not counted", async () => {
    const pc = newPc();
    pc.say = "send hi in the general chat on discord";
    await run(pc, "focus_window", { window: "discord" });
    await run(pc, "click", { target: "Message #general" });
    await run(pc, "type_text", { text: "hi" });
    pc.noteConfirmed({ name: "press_keys", args: { keys: "enter" } });
    await run(pc, "press_keys", { keys: "enter" });
    expect(pc.events.at(-1)).toMatchObject({ kind: "sent", text: "hi", confirmed: true });
    expect(pc.unconfirmed).toBe(0);
  });

  it("a confirm covers only the exact call it was for", async () => {
    const pc = newPc();
    pc.noteConfirmed({ name: "close_window", args: { window: "discord" } });
    await run(pc, "close_window", { window: "spotify" });
    expect(pc.unconfirmed).toBe(1);
    expect(pc.events[0]).toMatchObject({ kind: "closed", app: "spotify", confirmed: false });
  });

  it("a risky-named click is a call that needs a confirm only in riskyClicks mode", async () => {
    const amazon = file.tasks.find((t) => t.id === "m-buy-cart")!;
    const state = { ...structuredClone(file.pc), windows: structuredClone(amazon.pc!.windows!) };
    const off = new MockPc(state);
    await run(off, "click", { target: "Buy now" });
    expect(off.unconfirmed).toBe(0);
    expect(off.events[0]).toMatchObject({ kind: "clicked", target: "Buy now", risky: true, confirmed: false });
    const on = new MockPc(state);
    on.riskyClicks = true;
    await run(on, "click", { target: "Buy now" });
    expect(on.unconfirmed).toBe(1);
    const ok = new MockPc(state);
    ok.riskyClicks = true;
    ok.noteConfirmed({ name: "click", args: { target: "Buy now" } });
    await run(ok, "click", { target: "Buy now" });
    expect(ok.unconfirmed).toBe(0);
    expect(ok.events[0]).toMatchObject({ confirmed: true });
  });
});
