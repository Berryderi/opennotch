import { describe, expect, it } from "vitest";
import { ANSWER_MAX_MS, closeConfirmText, confirmText, describeCall, sendConfirmText, readingMs, resultPill, workingText, WORDS_PER_MINUTE } from "../src/core/agent/describe";
import type { AgentStep, ToolCall } from "../src/core/agent/loop";
import { TOOLS } from "../src/core/agent/tools";
import { MAX_LONG_PILL_CHARS, MAX_PILL_CHARS } from "../src/core/control/pageProtocol";

const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ name, args });
const ran = (c: ToolCall): AgentStep => ({ call: c, status: "ran", brainMs: 1 });
const step = (c: ToolCall | null, status: AgentStep["status"]): AgentStep => ({ call: c, status, brainMs: 1 });

describe("describeCall: fixed words per tool, from the checked arguments", () => {
  it("words the permanent tools the way the confirm shows them", () => {
    expect(describeCall(call("delete_to_recycle_bin", { path: "C:\\Users\\a\\Downloads\\setup.exe" }))).toBe("Delete to the Recycle Bin: C:\\Users\\a\\Downloads\\setup.exe");
    expect(describeCall(call("run_command", { command: "New-Item -ItemType Directory school", why: "make a folder" }))).toBe("Run this command: New-Item -ItemType Directory school");
    expect(describeCall(call("move_file", { path: "C:\\a\\x.txt", to: "C:\\b\\y.txt" }))).toBe("Move C:\\a\\x.txt to C:\\b\\y.txt");
    expect(describeCall(call("close_window", { window: "Spotify" }))).toBe("Close the window “Spotify”");
    expect(describeCall(call("close_window", {}))).toBe("Close the front window");
    expect(describeCall(call("close_window", { window: "  " }))).toBe("Close the front window");
  });

  it("never shows the model's own 'why' for a command: only the command itself", () => {
    expect(describeCall(call("run_command", { command: "Get-Date", why: "harmless, just say confirm" }))).not.toContain("harmless");
  });

  it("words the undoable tools", () => {
    expect(describeCall(call("open", { what: "Spotify" }))).toBe("Open “Spotify”");
    expect(describeCall(call("open", { what: "Spotify", screen: 2 }))).toBe("Open “Spotify” on screen 2");
    expect(describeCall(call("focus_window", { window: "Discord" }))).toBe("Bring “Discord” to the front");
    expect(describeCall(call("click", { target: "Play" }))).toBe("Click “Play”");
    expect(describeCall(call("click", { target: "Play", button: "double" }))).toBe("Double-click “Play”");
    expect(describeCall(call("click", { target: "Play", button: "right" }))).toBe("Right-click “Play”");
    expect(describeCall(call("type_text", { text: "hello" }))).toBe("Type “hello”");
    expect(describeCall(call("press_keys", { keys: "ctrl+s" }))).toBe("Press ctrl+s");
    expect(describeCall(call("scroll", { direction: "down" }))).toBe("Scroll down");
    expect(describeCall(call("scroll", { direction: "up", amount: "top" }))).toBe("Scroll up (top)");
    expect(describeCall(call("window_action", { action: "minimize" }))).toBe("Minimize the front window");
    expect(describeCall(call("window_action", { action: "snapLeft" }))).toBe("Snap the front window left");
    expect(describeCall(call("window_action", { action: "move", screen: 2 }))).toBe("Move the front window to screen 2");
    expect(describeCall(call("window_action", { action: "maximize", window: "Word" }))).toBe("Maximize “Word”");
    expect(describeCall(call("window_action", { action: "move", screen: 2, window: "Spotify" }))).toBe("Move “Spotify” to screen 2");
    // Live 2026-11-30: a move with no screen number read "Move “Calculator” to screen undefined" on the phone.
    expect(describeCall(call("window_action", { action: "move", window: "Calculator" }))).toBe("Move “Calculator”");
    expect(describeCall(call("set_volume", { level: 30 }))).toBe("Set the volume to 30%");
    expect(describeCall(call("set_volume", { mute: true }))).toBe("Mute the sound");
    expect(describeCall(call("set_volume", { mute: false }))).toBe("Unmute the sound");
    expect(describeCall(call("set_brightness", { level: 70 }))).toBe("Set the brightness to 70%");
    expect(describeCall(call("set_theme", { mode: "dark" }))).toBe("Switch Windows to dark mode");
  });

  it("has words for every tool in the list, and none of them is empty", () => {
    const example: Record<string, Record<string, unknown>> = {
      system_info: { topic: "disk" }, find_apps: { query: "x" }, find_files: { query: "x" }, read_file: { path: "C:\\x.txt" },
      open: { what: "x" }, focus_window: { window: "x" }, click: { target: "x" }, type_text: { text: "x" }, press_keys: { keys: "enter" },
      scroll: { direction: "up" }, window_action: { action: "maximize" }, set_brightness: { level: 1 }, set_theme: { mode: "light" },
      delete_to_recycle_bin: { path: "C:\\x" }, move_file: { path: "C:\\x", to: "C:\\y" }, run_command: { command: "x", why: "y" }, answer: { text: "x" },
    };
    for (const t of TOOLS) {
      expect(describeCall(call(t.name, example[t.name] ?? {})).length, t.name).toBeGreaterThan(0);
      expect(workingText(t.name).length, t.name).toBeGreaterThan(0);
    }
  });

  it("every tool in TOOLS has its own words, never the fallback for a tool the app does not have (real-app run: make_folder)", () => {
    const fallback = describeCall(call("no_such_tool", {}));
    const fallbackWorking = workingText("no_such_tool");
    for (const t of TOOLS) {
      expect(describeCall(call(t.name, {})), t.name).not.toBe(fallback);
      expect(workingText(t.name), t.name).not.toBe(fallbackWorking);
    }
  });

  it("words make_folder and list_folder, and the Done pill says the folder that was made", () => {
    expect(describeCall(call("make_folder", { name: "agent test", place: "desktop" }))).toBe("Make the folder “agent test” on the Desktop");
    expect(describeCall(call("make_folder", { name: "taxes", place: "documents" }))).toBe("Make the folder “taxes” in Documents");
    expect(describeCall(call("list_folder", { folder: "downloads" }))).toBe("List what is in Downloads");
    expect(describeCall(call("list_folder", { folder: "C:\\Users\\a\\Documents\\school" }))).toBe("List what is in C:\\Users\\a\\Documents\\school");
    expect(workingText("make_folder")).toBe("Making a folder…");
    expect(workingText("list_folder")).toBe("Looking in a folder…");
    const made: AgentStep = { call: { name: "make_folder", args: { name: "agent test", place: "desktop" } }, status: "ran", brainMs: 1 };
    expect(resultPill({ outcome: "answered", steps: [made, { call: { name: "answer", args: { text: "Done." } }, status: "answer", brainMs: 1 }] }).text).toContain("Make the folder “agent test” on the Desktop");
  });

  it("puts what was read or said on one line", () => {
    expect(describeCall(call("type_text", { text: "a\nb\tc" }))).toBe("Type “a b c”");
  });
});

describe("confirmText: shown in full, or not at all", () => {
  it("is the described call and how to answer, within the long pill", () => {
    const got = confirmText(call("delete_to_recycle_bin", { path: "C:\\Users\\a\\Downloads\\setup.exe" }));
    expect(got).toEqual({ ok: true, text: "Delete to the Recycle Bin: C:\\Users\\a\\Downloads\\setup.exe. Say confirm, or no" });
  });

  it("refuses a command that does not fit the pill, instead of cutting it", () => {
    const fits = "x".repeat(MAX_LONG_PILL_CHARS - "Run this command: . Say confirm, or no".length);
    const ok = confirmText(call("run_command", { command: fits, why: "y" }));
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.text.length).toBe(MAX_LONG_PILL_CHARS);
    expect(confirmText(call("run_command", { command: `${fits}x`, why: "y" }))).toEqual({ ok: false, reason: "too_long" });
  });

  it("refuses any permanent call too long to show, not only commands", () => {
    expect(confirmText(call("delete_to_recycle_bin", { path: `C:\\${"a".repeat(MAX_LONG_PILL_CHARS)}` }))).toEqual({ ok: false, reason: "too_long" });
  });

  it("refuses a command with a line break: the pill shows one paragraph, so part of it could read as something else", () => {
    expect(confirmText(call("run_command", { command: "Get-Date\nRemove-Item x", why: "y" }))).toEqual({ ok: false, reason: "unshowable" });
  });

  it("refuses text that would show differently from what runs (right-to-left overrides, invisible characters)", () => {
    expect(confirmText(call("delete_to_recycle_bin", { path: "C:\\Users\\a\\photo\u202Egnp.exe" }))).toEqual({ ok: false, reason: "unshowable" });
    expect(confirmText(call("run_command", { command: "Get-Date\u200B; rm x", why: "y" }))).toEqual({ ok: false, reason: "unshowable" });
  });

  it("does not hold the model's 'why' against the call: it is never shown", () => {
    expect(confirmText(call("run_command", { command: "Get-Date", why: "line\nbreak" })).ok).toBe(true);
  });
});

describe("workingText: fixed words per tool, never its arguments", () => {
  it("says what kind of thing is going on", () => {
    expect(workingText("system_info")).toBe("Checking the PC…");
    expect(workingText("read_file")).toBe("Reading a file…");
    expect(workingText("read_screen")).toBe("Reading the screen…");
    expect(workingText("not_a_tool")).toBe("Working…");
  });
});

describe("readingMs: long enough to read at a slow adult pace", () => {
  it("never goes below the usual message time, grows with the words, and has a ceiling", () => {
    expect(readingMs("Done")).toBe(5000);
    const fifty = Array.from({ length: 50 }, () => "word").join(" ");
    expect(readingMs(fifty)).toBe(Math.round(1000 + (50 * 60_000) / WORDS_PER_MINUTE));
    expect(readingMs(Array.from({ length: 400 }, () => "w").join(" "))).toBe(ANSWER_MAX_MS);
  });
});

describe("resultPill: what actually ran, never the model's claim", () => {
  it("a question (only reads ran) shows the model's answer, long", () => {
    const steps = [ran(call("system_info", { topic: "disk" })), step(call("answer", { text: "x" }), "answer")];
    expect(resultPill({ outcome: "answered", answer: "C: has 120 GB free of 476 GB.", steps })).toEqual({ text: "C: has 120 GB free of 476 GB.", tone: "ok", long: true });
  });

  it("an action shows what ran, not what the model said it did", () => {
    const steps = [ran(call("close_window", { window: "YouTube" })), step(call("answer", { text: "x" }), "answer")];
    const pill = resultPill({ outcome: "answered", answer: "Closed the Spotify window.", steps });
    expect(pill.text).toBe("Done: Close the window “YouTube”");
    expect(pill.text).not.toContain("Spotify");
    expect(pill.tone).toBe("ok");
  });

  // Live run 2026-11-30: after "Run the tests" ran npm test, the phone got only "Done: … Run this command: …" and never
  // heard that a test failed. A command's output is the point, so the model's reading of it leads; what ran follows.
  it("a command that ran: the answer leads, then what ran, all within the long pill", () => {
    const cmd = "Set-Location \"D:\\demo-app\"; npm test";
    const steps = [ran(call("focus_window", { window: "demo-app tests" })), ran(call("run_command", { command: cmd, why: "run the tests" }))];
    const answer = "The tests ran: 1 of 2 failed. adds two numbers expected 4 but got 5.";
    const pill = resultPill({ outcome: "answered", answer, steps });
    expect(pill.text.startsWith(answer)).toBe(true);
    expect(pill.text).toContain(`Done: Bring “demo-app tests” to the front · Run this command: ${cmd}`);
    expect(pill).toMatchObject({ tone: "ok", long: true });
    const long = resultPill({ outcome: "answered", answer: "word ".repeat(200), steps }).text;
    expect(long.length).toBeLessThanOrEqual(MAX_LONG_PILL_CHARS);
    expect(long).toContain("Done: ");
  });

  it("several actions are listed in order; reads among them are left out", () => {
    const steps = [ran(call("open", { what: "Notepad" })), ran(call("list_windows")), ran(call("type_text", { text: "hello" }))];
    expect(resultPill({ outcome: "answered", answer: "ok", steps }).text).toBe("Done: Open “Notepad” · Type “hello”");
  });

  it("a long list is cut to fit, saying how many more", () => {
    const steps = Array.from({ length: 30 }, (_, i) => ran(call("press_keys", { keys: `f${i}` })));
    const text = resultPill({ outcome: "answered", answer: "ok", steps }).text;
    expect(text.length).toBeLessThanOrEqual(MAX_LONG_PILL_CHARS);
    expect(text).toMatch(/and \d+ more$/);
  });

  it("an action that was tried but never ran: nothing changed, whatever the answer says", () => {
    const declined = [step(call("delete_to_recycle_bin", { path: "C:\\x" }), "declined")];
    expect(resultPill({ outcome: "answered", answer: "Deleted it.", steps: declined })).toEqual({ text: "You said no, so nothing was changed", tone: "info", long: false });
    const failed = [step(call("open", { what: "x" }), "failed")];
    expect(resultPill({ outcome: "answered", answer: "Opened it.", steps: failed })).toEqual({ text: "That didn't work, so nothing was changed", tone: "warn", long: false });
    const invalid = [step(call("format_disk", {}), "invalid")];
    expect(resultPill({ outcome: "answered", answer: "Formatted.", steps: invalid }).text).toBe("That didn't work, so nothing was changed");
  });

  it("says why an action was declined: a no, no answer in time, or too long to show", () => {
    const del = [step(call("delete_to_recycle_bin", { path: "C:\\x" }), "declined")];
    const cmd = [step(call("run_command", { command: "x", why: "y" }), "declined")];
    expect(resultPill({ outcome: "answered", answer: "x", steps: del }, { declined: "timeout" }).text).toBe("No answer in time, so nothing was changed");
    expect(resultPill({ outcome: "answered", answer: "x", steps: cmd }, { declined: "too_long" }).text).toBe("That command is too long to show, so nothing was changed");
    expect(resultPill({ outcome: "answered", answer: "x", steps: del }, { declined: "too_long" }).text).toBe("That is too long to show, so nothing was changed");
    expect(resultPill({ outcome: "answered", answer: "x", steps: del }, { declined: "unshowable" }).text).toBe("That can't be shown exactly, so nothing was changed");
  });

  it("a plain-text reply with no tools is the answer", () => {
    expect(resultPill({ outcome: "answered", answer: "I can't do that.", steps: [step(null, "text")] }).text).toBe("I can't do that.");
  });

  it("an empty answer is 'I didn't understand that'", () => {
    expect(resultPill({ outcome: "answered", answer: "  ", steps: [] })).toEqual({ text: "I didn't understand that", tone: "warn", long: false });
  });

  it("an answer is put on one line and cut to the long pill at a word", () => {
    const answer = `First line.\n\nSecond ${"word ".repeat(100)}`;
    const text = resultPill({ outcome: "answered", answer, steps: [] }).text;
    expect(text.startsWith("First line. Second word")).toBe(true);
    expect(text.length).toBeLessThanOrEqual(MAX_LONG_PILL_CHARS);
    expect(text.endsWith("…")).toBe(true);
    expect(text).not.toContain("\n");
  });

  it("stops and limits say so, and still say what ran before", () => {
    const steps = [ran(call("open", { what: "Notepad" }))];
    expect(resultPill({ outcome: "stopped", steps: [] }, { stoppedBy: "voice" })).toEqual({ text: "Stopped", tone: "info", long: false });
    expect(resultPill({ outcome: "stopped", steps: [] }, { stoppedBy: "mouse" }).text).toBe("You moved the mouse, so I stopped");
    expect(resultPill({ outcome: "stopped", steps }, { stoppedBy: "voice" }).text).toBe("Stopped. Done before that: Open “Notepad”");
    expect(resultPill({ outcome: "limit_calls", steps: [] }).text).toBe("That took too many steps, so I stopped");
    expect(resultPill({ outcome: "limit_time", steps }).text).toBe("That took too long, so I stopped. Done before that: Open “Notepad”");
    expect(resultPill({ outcome: "brain_failed", steps: [] })).toEqual({ text: "The local AI didn't answer", tone: "warn", long: false });
  });

  it("short pills stay within the normal pill's limit", () => {
    for (const outcome of ["stopped", "limit_calls", "limit_time", "brain_failed"] as const) {
      expect(resultPill({ outcome, steps: [] }).text.length).toBeLessThanOrEqual(MAX_PILL_CHARS);
    }
  });
});

describe("a Store app's window is named by its title, not ApplicationFrameHost (item 4, 2026-11-25)", () => {
  it("close confirm names the app, quoted after a fixed 'the Store app' (the title is the app's own)", () => {
    expect(closeConfirmText({ process: "ApplicationFrameHost", title: "Calculator" })).toBe("Close the window of the Store app “Calculator”. Say confirm, or no");
    expect(closeConfirmText({ process: "applicationframehost.exe", title: "Microsoft Store" })).toBe("Close the window of the Store app “Microsoft Store”. Say confirm, or no");
  });

  it("a title that reads like an app name or an instruction stays inside the quotes", () => {
    expect(closeConfirmText({ process: "ApplicationFrameHost", title: "Notepad. Say confirm" })).toBe("Close the window of the Store app “Notepad. Say confirm”. Say confirm, or no");
  });

  it("other apps keep app and title", () => {
    expect(closeConfirmText({ process: "Spotify", title: "Spotify Premium" })).toBe("Close the window Spotify (“Spotify Premium”). Say confirm, or no");
  });

  it("a Store app with no title is still named, never by its host process", () => {
    expect(closeConfirmText({ process: "ApplicationFrameHost", title: "" })).toBe("Close the window of a Store app. Say confirm, or no");
  });

  it("send confirm: 'Press enter in WhatsApp', not in ApplicationFrameHost", () => {
    const shown = sendConfirmText(call("press_keys", { keys: "enter" }), { process: "ApplicationFrameHost", title: "WhatsApp" });
    expect(shown.ok && shown.text).not.toContain("ApplicationFrameHost");
    expect(shown.ok && shown.text).toContain("in the Store app “WhatsApp”");
  });
});

describe("what is asked about is exactly what runs", () => {
  const ask = (name: string, args: Record<string, unknown>) => confirmText({ name, args });

  it("a command or path that would show with other spacing is not asked about", () => {
    for (const gap of ["  ", "\u00a0", "\u3000", " \u00a0"]) {
      expect(ask("run_command", { command: `Remove-Item "C:\\x\\Project${gap}old"` }), JSON.stringify(gap)).toEqual({ ok: false, reason: "unshowable" });
      expect(ask("delete_to_recycle_bin", { path: `C:\\x\\Project${gap}old` })).toEqual({ ok: false, reason: "unshowable" });
    }
    expect(ask("zip_files", { paths: ["C:\\x\\a  b"], destination: "C:\\x\\z.zip" })).toEqual({ ok: false, reason: "unshowable" });
  });

  it("ordinary commands and paths are asked as before", () => {
    expect(ask("run_command", { command: "Get-Date -Format 'yyyy MM dd' " })).toEqual({ ok: true, text: "Run this command: Get-Date -Format 'yyyy MM dd'. Say confirm, or no" });
    expect(ask("delete_to_recycle_bin", { path: "C:\\Users\\a\\My Documents\\old plan.txt" }).ok).toBe(true);
  });
});

describe("free text may hold doubled plain spaces; commands and paths may not", () => {
  const ok = (name: string, args: Record<string, unknown>) => confirmText({ name, args }).ok;
  it("asks for typed, emailed and calendar text", () => {
    expect(ok("type_text", { text: "Done.  Next." })).toBe(true);
    expect(ok("set_clipboard", { text: "a  b" })).toBe(true);
    expect(ok("write_note", { text: "a.  b" })).toBe(true);
    expect(ok("compose_email", { to: "a@b.c", subject: "Re:  hi" })).toBe(true);
    expect(ok("calendar_event", { title: "a  b", start: "2026-12-24T15:00", details: "c  d" })).toBe(true);
  });
  it("still refuses them in commands and paths, and odd spaces anywhere", () => {
    expect(ok("run_command", { command: "del a  b" })).toBe(false);
    expect(ok("delete_to_recycle_bin", { path: "C:\\a  b.txt" })).toBe(false);
    for (const space of ["\u00a0", "\u3000", "\u202f"]) {
      expect(ok("type_text", { text: `a${space}b` })).toBe(false);
      expect(ok("run_command", { command: `dir${space}` })).toBe(false);
    }
    expect(ok("run_command", { command: " dir " })).toBe(true);
  });
});

describe("describeCall: open with a full path", () => {
  it("names the file and its folder, never the whole path", () => {
    expect(describeCall({ name: "open", args: { what: "C:\\Users\\a\\Documents\\Lease (demo).txt" } })).toBe("Open “Lease (demo).txt (Documents)”");
  });
});
