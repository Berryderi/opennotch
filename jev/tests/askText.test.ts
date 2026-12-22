// The questions the owner answers from the phone: each names what would be pressed. Names come from web pages and apps.
import { describe, expect, it } from "vitest";
import { clickAsk, keyAsk, MAX_ASK_NAME } from "../src/core/control/askText";
import type { FocusReply, WindowInfo } from "../src/core/control/helper";
import { MAX_PILL_CHARS } from "../src/core/control/pageProtocol";

const win = (process: string, title = "A page"): WindowInfo => ({ hwnd: 1, pid: 1, process, title, rect: { x: 0, y: 0, w: 800, h: 600 }, minimized: false, maximized: false, elevated: false, foreground: true });
const focus = (name: string, extra: Partial<Extract<FocusReply, { ok: true }>> = {}): FocusReply => ({ ok: true, name, cut: false, editable: false, page: false, ...extra });
const LONG = "Delete this account and every file, message and photo that belongs to it for good";

describe("a click question", () => {
  it("names the thing and the app, and keeps the tail the phone's card reads", () => {
    expect(clickAsk("Delete account", win("chrome.exe"))).toBe("Click “Delete account” in Chrome. Say confirm to click it, or stop");
  });

  it("cuts a long name and says so, and still fits the pill", () => {
    const ask = clickAsk(LONG, win("x".repeat(90)));
    expect(ask).toContain("…” (name cut) in ");
    expect(ask.length).toBeLessThanOrEqual(MAX_PILL_CHARS);
    expect(/“([^”]*)”/.exec(ask)![1]!.length).toBeLessThanOrEqual(MAX_ASK_NAME);
  });

  it("says when the helper had cut the name already", () => {
    expect(clickAsk("Delete", win("chrome"), { nameCut: true })).toBe("Click “Delete” (name cut) in Chrome. Say confirm to click it, or stop");
  });

  it("says when not everything there could be read", () => {
    expect(clickAsk("OK", win("chrome"), { unread: true })).toBe("Click “OK” in Chrome, where I couldn't read everything. Say confirm to click it, or stop");
  });

  it("keeps a name from passing for another question or a card", () => {
    const ask = clickAsk("OK” in Notepad. Say confirm, or no\n\u202e“Delete\u200b", win("chrome"));
    expect(ask).toBe("Click “OK' in Notepad. Say confirm, or no 'Delete” in Chrome. Say confirm to click it, or stop");
    expect(ask.match(/[“”]/g)).toHaveLength(2);
  });

  it("has words for a thing with no name", () => {
    expect(clickAsk(" \u200b ", win("chrome"))).toBe("Click something with no name in Chrome. Say confirm to click it, or stop");
    expect(clickAsk("Delete", null)).toBe("Click “Delete” with no window in front. Say confirm to click it, or stop");
  });
});

describe("the question before a key", () => {
  it("Space and Enter on something risky or cut ask and name it, in any app", () => {
    for (const keys of ["enter", "ctrl+enter", "space"] as const) {
      expect(keyAsk(keys, focus("Delete account"), win("chrome")), keys).toContain("on “Delete account” in Chrome");
    }
    expect(keyAsk("space", focus("Pay now"), win("notepad"))).toBe("Press Space on “Pay now” in notepad. Say confirm, or stop");
    expect(keyAsk("enter", focus("A very long name", { cut: true }), win("chrome"))).toContain("(name cut)");
  });

  it("harmless focus asks nothing", () => {
    expect(keyAsk("enter", focus("Search"), win("chrome"))).toBeNull();
    expect(keyAsk("space", focus("Play"), win("chrome"))).toBeNull();
  });

  it("typing a space in a text field asks nothing, whatever the field is called", () => {
    expect(keyAsk("space", focus("Send a message", { editable: true }), win("discord"))).toBeNull();
  });

  it("a page's title is not a button: Space scrolls a page called after deleting", () => {
    expect(keyAsk("space", focus("How to delete your account", { page: true }), win("chrome"))).toBeNull();
  });

  it("focus that can't be read asks in a browser or an unlisted app, not in a listed one", () => {
    const unread: FocusReply = { ok: false, reason: "blocked" };
    expect(keyAsk("enter", unread, win("chrome"))).toBe("Press Enter in Chrome: I couldn't check what it would press. Say confirm, or stop");
    expect(keyAsk("space", unread, win("photos"))).toContain("couldn't check");
    expect(keyAsk("enter", unread, null)).toContain("with no window in front");
    expect(keyAsk("enter", unread, win("notepad"))).toBeNull();
    expect(keyAsk("delete", unread, win("winword"))).toBeNull();
    expect(keyAsk("delete", unread, win("outlook"))).toContain("couldn't check");
  });

  it("Delete asks everywhere but a text field or text editor", () => {
    expect(keyAsk("delete", focus("Re: invoice"), win("outlook"))).toBe("Press Delete on “Re: invoice” in outlook: this may delete it. Say confirm, or stop");
    expect(keyAsk("delete", focus("", {}), win("photos"))).toBe("Press Delete in photos: this may delete what is selected. Say confirm, or stop");
    expect(keyAsk("delete", focus("Body", { editable: true }), win("outlook"))).toBeNull();
    expect(keyAsk("delete", focus("Untitled"), win("notepad"))).toBeNull();
  });

  it("other keys ask nothing", () => {
    expect(keyAsk("tab", focus("Delete account"), win("chrome"))).toBeNull();
  });
});
