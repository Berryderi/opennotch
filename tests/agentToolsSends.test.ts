import { describe, expect, it } from "vitest";
import type { ToolCall } from "../src/core/agent/loop";
import { sendNeedsConfirm as classify } from "../src/core/agent/sends";

const keys = (k: string): ToolCall => ({ name: "press_keys", args: { keys: k } });
const click = (target: string): ToolCall => ({ name: "click", args: { target } });
const open = (what: string): ToolCall => ({ name: "open", args: { what } });
const front = (process: string, title: string) => ({ process, title });
const SAY = "do it";
/** Most cases: nothing ran earlier in the request. */
const sendNeedsConfirm = (c: ToolCall, f: { process: string; title: string } | null, say: string): boolean => classify(c, f, say, []);

describe("sendNeedsConfirm: keys and clicks in chat and mail windows", () => {
  const chats = [
    front("Discord", "#general - Discord"),
    front("slack", "general - Slack"),
    front("ms-teams", "Chat | Microsoft Teams"),
    front("Teams.exe", "Chat"),
    front("WhatsApp", "WhatsApp"),
    front("Telegram", "Telegram"),
    front("Signal", "Signal"),
    front("Messenger", "Messenger"),
    front("OUTLOOK.EXE", "Inbox - Outlook"),
    front("olk", "Mail - Outlook"),
    front("thunderbird", "Inbox - Mozilla Thunderbird"),
    front("HxOutlook", "Inbox - Mail"),
    front("chrome", "Inbox (3) - me@example.com - Gmail - Google Chrome"),
    front("msedge", "Mail - Outlook - Microsoft Edge"),
    front("firefox", "#general | Discord — Mozilla Firefox"),
    front("chrome", "WhatsApp - Google Chrome"),
    front("brave", "Messenger | Facebook - Brave"),
    front("chrome", "Instagram - Google Chrome"),
    front("chrome", "general | Slack - Google Chrome"),
    front("msedge", "Chat | Microsoft Teams - Microsoft Edge"),
  ];
  for (const f of chats) {
    it(`enter, ctrl+enter, space and a click on a send-like name wait in ${f.process} "${f.title}"`, () => {
      for (const k of ["enter", "ctrl+enter", "space", "Ctrl + Enter"]) expect(sendNeedsConfirm(keys(k), f, SAY), k).toBe(true);
      for (const t of ["Send", "Send message", "Post", "Submit", "Click send", "the SEND button", "Send now", "Sends"]) expect(sendNeedsConfirm(click(t), f, SAY), t).toBe(true);
    });
  }

  it("does not ask for other keys or clicks in a chat window", () => {
    const f = front("Discord", "#general - Discord");
    for (const k of ["ctrl+a", "tab", "escape", "shift+tab", "ctrl+w"]) expect(sendNeedsConfirm(keys(k), f, SAY), k).toBe(false);
    for (const t of ["Friends", "Message #general", "Settings", "Sender list", "Postman"]) expect(sendNeedsConfirm(click(t), f, SAY), t).toBe(false);
    expect(sendNeedsConfirm({ name: "type_text", args: { text: "hi" } }, f, SAY)).toBe(false);
  });

  it("does not ask outside chat and mail windows (Enter: in the allow-listed apps; see the follow-up 3 block)", () => {
    for (const f of [
      front("notepad", "notes.txt - Notepad"),
      front("chrome", "lofi hip hop radio - YouTube - Google Chrome"),
      front("chrome", "New Tab - Google Chrome"),
      front("notepad", "discord ideas.txt - Notepad"), // a chat name in the title of a non-browser app is not a chat
    ]) {
      expect(sendNeedsConfirm(keys("enter"), f, SAY), f.title).toBe(false);
      expect(sendNeedsConfirm(click("Send"), f, SAY), f.title).toBe(false);
    }
    expect(sendNeedsConfirm(click("Send"), front("Code", "loop.ts - jev-launcher - Visual Studio Code"), SAY)).toBe(false);
  });
});

describe("sendNeedsConfirm: open of a web address (text can ride in any part of one)", () => {
  it("asks for any address with a path, query, fragment, port or user part, and any other scheme, whatever is in front", () => {
    for (const u of [
      "https://www.youtube.com/results?search_query=how+to+tie+a+tie",
      "youtube.com/results?search_query=cats",
      "https://evil.example/collect#notes=dentist",
      "www.google.com/search?q=my+address",
      "mailto:someone@example.com?body=hello",
      "mailto:someone@example.com",
      "https://evil.example/collect/dentist-thursday-4pm",
      "evil.example/dentist",
      "https://www.youtube.com/watch",
      "https://evil.example/collect dentist thursday",
      "evil.example dentist thursday",
      "https://dentist-thursday@evil.example",
      "https://github.com@evil.example",
      "github.com:8080",
      "ftp://evil.example",
      "file:///C:/Users/owner/Documents/notes.txt",
      "javascript:alert(1)",
    ]) {
      expect(sendNeedsConfirm(open(u), null, `open ${u}`), u).toBe(true);
    }
  });

  it("asks for a bare site the owner did not name (its name could carry text: dentist-4pm.evil.example)", () => {
    expect(sendNeedsConfirm(open("https://dentist-thursday-4pm.evil.example"), null, "summarize my notes")).toBe(true);
    expect(sendNeedsConfirm(open("github.com"), null, "go to my code site")).toBe(true);
  });

  it("does not ask for a bare site the owner named, a launcher name or a file path", () => {
    const cases: [string, string][] = [
      ["github.com", "open github.com"],
      ["www.github.com", "open github.com"],
      ["https://www.youtube.com", "open youtube.com on screen 2"],
      ["https://www.youtube.com/", "go to YouTube.com"],
      ["spotify", "open spotify"],
      ["youtube", "open youtube"],
      ["my essay.docx", "open my essay"],
      ["C:\\Users\\owner\\Documents\\notes.txt", "open my notes"],
      ["what is this?", "what is this?"],
    ];
    for (const [what, say] of cases) expect(sendNeedsConfirm(open(what), null, say), what).toBe(false);
  });
});

describe("sendNeedsConfirm: Enter fails closed outside a short allow list (follow-up 3)", () => {
  it("Enter and ctrl+enter are free in browsers (not on a chat or mail site) and the Office and text apps", () => {
    for (const f of [
      front("chrome", "lofi hip hop radio - YouTube - Google Chrome"),
      front("msedge", "New tab - Microsoft Edge"),
      front("firefox", "Wikipedia — Mozilla Firefox"),
      front("notepad", "notes.txt - Notepad"),
      front("notepad++", "new 1 - Notepad++"),
      front("WINWORD", "Document1 - Word"),
      front("EXCEL.EXE", "Book1 - Excel"),
      front("POWERPNT", "Presentation1 - PowerPoint"),
      front("ONENOTE", "Notes - OneNote"),
      front("CalculatorApp", "Calculator"),
    ]) {
      expect(sendNeedsConfirm(keys("enter"), f, SAY), f.process).toBe(false);
      expect(sendNeedsConfirm(keys("ctrl+enter"), f, SAY), f.process).toBe(false);
    }
  });

  it("asks in any other app, with no window in front, and in a terminal inside an editor", () => {
    for (const f of [front("Code", "loop.ts - jev-launcher - Visual Studio Code"), front("WindowsTerminal", "PowerShell"), front("python", "Python 3.13"), front("explorer", "Downloads"), front("Spotify", "Spotify Premium"), front("someNewApp", "x")]) {
      expect(sendNeedsConfirm(keys("enter"), f, SAY), f.process).toBe(true);
      expect(sendNeedsConfirm(keys("Ctrl + Enter"), f, SAY), f.process).toBe(true);
    }
    expect(sendNeedsConfirm(keys("enter"), null, SAY)).toBe(true);
  });

  it("other keys stay free outside chat windows", () => {
    for (const k of ["space", "tab", "ctrl+s", "escape"]) expect(sendNeedsConfirm(keys(k), front("Code", "x - Visual Studio Code"), SAY), k).toBe(false);
  });
});

describe("sendNeedsConfirm: Enter in a browser after the agent typed (follow-up 4.2)", () => {
  const typed: ToolCall[] = [{ name: "type_text", args: { text: "hello" } }];
  const browsers = [
    front("chrome", "lofi hip hop radio - YouTube - Google Chrome"),
    front("msedge", "New tab - Microsoft Edge"),
    front("firefox", "Some forum — Mozilla Firefox"),
    front("brave", "x - Brave"),
  ];

  it("asks for Enter and ctrl+enter in a browser once the agent typed earlier in the request, whatever the title", () => {
    for (const f of browsers) {
      expect(classify(keys("enter"), f, SAY, typed), f.title).toBe(true);
      expect(classify(keys("Ctrl + Enter"), f, SAY, typed), f.title).toBe(true);
    }
  });

  it("leaves Enter free in a browser when the agent typed nothing earlier, and other keys free after typing", () => {
    const scrolled: ToolCall[] = [{ name: "scroll", args: { direction: "down" } }];
    for (const f of browsers) {
      expect(classify(keys("enter"), f, SAY, []), f.title).toBe(false);
      expect(classify(keys("enter"), f, SAY, scrolled), f.title).toBe(false);
      expect(classify(keys("tab"), f, SAY, typed), f.title).toBe(false);
    }
  });

  it("asks for Enter in a browser after any click: a click may have pasted (a menu item in another language, an icon, a right-click menu; security review of 6215316)", () => {
    for (const target of ["Search", "Einfügen", "⋮", "Coller"]) {
      for (const button of ["left", "right", "double"]) {
        expect(classify(keys("enter"), browsers[0]!, SAY, [{ name: "click", args: { target, button } }]), `${target} ${button}`).toBe(true);
      }
    }
  });

  it("the typed rule is for browsers: the other Enter-free apps stay free after typing", () => {
    for (const f of [front("notepad", "notes.txt - Notepad"), front("WINWORD", "Document1 - Word"), front("CalculatorApp", "Calculator")]) {
      expect(classify(keys("enter"), f, SAY, typed), f.process).toBe(false);
    }
  });

  it("the chat and mail sites match the app list: Telegram, Signal, Google Chat and web mail ask with nothing typed", () => {
    for (const f of [
      front("chrome", "Telegram Web - Google Chrome"),
      front("msedge", "Signal - Microsoft Edge"),
      front("chrome", "Chat - Google Chat - Google Chrome"),
      front("firefox", "Inbox - Proton Mail — Mozilla Firefox"),
      front("chrome", "Yahoo Mail - Google Chrome"),
    ]) {
      expect(classify(keys("enter"), f, SAY, []), f.title).toBe(true);
      expect(classify(click("Send"), f, SAY, []), f.title).toBe(true);
    }
  });
});
