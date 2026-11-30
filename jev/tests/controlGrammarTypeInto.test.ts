// Item 2 (2026-11-25): "say where to type". The text typed is still only the words said.
import { describe, expect, it } from "vitest";
import { parseCommand, typeIntoWindow, type GrammarContext } from "../src/core/control/grammar";
import { typedPlaceholder } from "../src/core/control/text";

const ctx: GrammarContext = { screens: 2, head: false, numbersShown: false, awaitingConfirm: false };
const steps = (say: string) => {
  const p = parseCommand(say, ctx);
  return p?.kind === "steps" ? p.steps : p;
};

describe("type X in the Y box: click the box, then type", () => {
  it.each([
    ["type cats in the search box", "search box", "cats"],
    ["type cats into the search box", "search box", "cats"],
    ["type Cats in search box", "search box", "Cats"],
    ["type hello world in the message field", "message field", "hello world"],
    ["type github.com in the address bar", "address bar", "github.com"],
  ])("%s", (say, box, text) => {
    expect(steps(say)).toEqual([{ op: "click", what: box, button: "left" }, { op: "type", text }]);
  });

  it("keeps a trailing 'and press enter'", () => {
    expect(steps("type lofi beats in the search box and press enter")).toEqual([
      { op: "click", what: "search box", button: "left" },
      { op: "type", text: "lofi beats" },
      { op: "press", keys: "enter" },
    ]);
  });

  it("a sentence that only mentions a box later is still typed whole when the box is not at the end", () => {
    expect(steps("type the box in the corner")).toEqual([{ op: "type", text: "the box in the corner" }]);
  });

  it("nothing before 'in' is not a type command", () => {
    expect(steps("type in the search box")).toEqual([{ op: "type", text: "in the search box" }]);
  });
});

describe("click X and type Y", () => {
  it.each([
    ["click the search box and type cats", "search box", "cats"],
    ["click on the search bar then type Cats", "search bar", "Cats"],
    ["click the message box and then type see you at 5", "message box", "see you at 5"],
    ["uh click search and type dogs", "search", "dogs"],
  ])("%s", (say, what, text) => {
    expect(steps(say)).toEqual([{ op: "click", what, button: "left" }, { op: "type", text }]);
  });

  it("with 'and press enter' at the end", () => {
    expect(steps("click the search box and type cats and press enter")).toEqual([
      { op: "click", what: "search box", button: "left" },
      { op: "type", text: "cats" },
      { op: "press", keys: "enter" },
    ]);
  });

  it("typed words keep the casing and are never read as commands", () => {
    expect(steps("click the box and type Stop That")).toEqual([
      { op: "click", what: "box", button: "left" },
      { op: "type", text: "Stop That" },
    ]);
  });

  it("'type' as part of a name is left to the old reading", () => {
    // No joiner before "type": the whole thing is a name to click.
    expect(steps("click font type")).toEqual([{ op: "click", what: "font type", button: "left" }]);
  });
});

describe("typeIntoWindow: 'type X in <window>' (the controller checks the window is open)", () => {
  it.each([
    ["type hello in notepad", "notepad", "hello"],
    ["type hello into notepad", "notepad", "hello"],
    ["type Dear Sam in word", "word", "Dear Sam"],
    ["type hi there in the discord app", "discord", "hi there"],
    ["type hello in file explorer", "file explorer", "hello"],
  ])("%s", (say, window, text) => {
    expect(typeIntoWindow(say)).toEqual({ window, steps: [{ op: "focus", what: window }, { op: "type", text }] });
  });

  it("with 'and press enter'", () => {
    expect(typeIntoWindow("type hello in discord and press enter")).toEqual({
      window: "discord",
      steps: [{ op: "focus", what: "discord" }, { op: "type", text: "hello" }, { op: "press", keys: "enter" }],
    });
  });

  it("the literal reading is what the grammar itself returns", () => {
    expect(steps("type hello in notepad")).toEqual([{ op: "type", text: "hello in notepad" }]);
  });

  it.each(["type hello", "type in notepad", "type hello in", "type cats in the search box", "type meet me in the big old red barn", "click notepad"])("null for %s", (say) => {
    expect(typeIntoWindow(say)).toBeNull();
  });
});

describe("typedPlaceholder: words that stand for text he did not say", () => {
  it.each(["my name", "My Name", "my email", "my email address", "my address", "my phone number", "my password", "my username"])("%s", (text) => {
    expect(typedPlaceholder(text)).toBe(true);
  });

  it.each(["hello", "my name is Sam", "name", "my cat"])("not %s", (text) => {
    expect(typedPlaceholder(text)).toBe(false);
  });
});
