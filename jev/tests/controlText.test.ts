import { describe, expect, it } from "vitest";
import { normalise, numberFromWords, stripFillers, typedTextFromUtterance } from "../src/core/control/text";

describe("normalise", () => {
  it("lowercases, strips punctuation and collapses spaces", () => {
    expect(normalise("Open Chrome on screen 2.")).toBe("open chrome on screen 2");
    expect(normalise("  Hello,   World!!  ")).toBe("hello world");
    expect(normalise("Screen one, open YouTube?")).toBe("screen one open youtube");
  });

  it("keeps punctuation inside words", () => {
    expect(normalise("go to github.com.")).toBe("go to github.com");
    expect(normalise("Don't stop")).toBe("don't stop");
    expect(normalise("Don’t stop")).toBe("don't stop");
    expect(normalise("say user@example.com now")).toBe("say user@example.com now");
    expect(normalise("at 10:30")).toBe("at 10:30");
    expect(normalise("well-known")).toBe("well-known");
  });

  it("drops punctuation at word edges", () => {
    expect(normalise("'quoted' -dash- .dot.")).toBe("quoted dash dot");
    expect(normalise("a . b")).toBe("a b");
    expect(normalise("...")).toBe("");
    expect(normalise("")).toBe("");
  });

  it("keeps non-English letters and digits", () => {
    expect(normalise("Café Über 42")).toBe("café über 42");
  });
});

describe("numberFromWords", () => {
  const cases: [string, number][] = [
    ["0", 0], ["zero", 0], ["1", 1], ["one", 1], ["nine", 9], ["ten", 10], ["twelve", 12], ["nineteen", 19],
    ["twenty", 20], ["twenty one", 21], ["twenty-one", 21], ["Twenty One.", 21], ["21", 21], ["ninety nine", 99],
    ["forty", 40], ["one hundred", 100], ["a hundred", 100], ["two hundred and five", 205],
    ["one hundred twenty three", 123], ["nine hundred ninety nine", 999], ["999", 999], ["007", 7],
  ];
  for (const [input, want] of cases) {
    it(`${input} -> ${want}`, () => {
      expect(numberFromWords(input)).toBe(want);
    });
  }

  it("reads to / too as two where a number is expected", () => {
    expect(numberFromWords("to")).toBe(2);
    expect(numberFromWords("too")).toBe(2);
    expect(numberFromWords("twenty to")).toBe(22);
  });

  const notNumbers = ["", "   ", "chrome", "twenty twenty", "one one", "hundred", "twenty hundred", "ten one", "1000", "one thousand", "12abc", "1.5"];
  for (const input of notNumbers) {
    it(`rejects ${JSON.stringify(input)}`, () => {
      expect(numberFromWords(input)).toBeNull();
    });
  }
});

describe("stripFillers", () => {
  it("removes polite words at the edges", () => {
    expect(stripFillers("Please open Chrome")).toBe("open chrome");
    expect(stripFillers("open chrome, please.")).toBe("open chrome");
    expect(stripFillers("Hey, could you please open Chrome?")).toBe("open chrome");
    expect(stripFillers("Okay can you scroll down")).toBe("scroll down");
    expect(stripFillers("hey hey okay please open chrome please")).toBe("open chrome");
  });

  it("removes um and uh anywhere", () => {
    expect(stripFillers("um open uh chrome")).toBe("open chrome");
  });

  it("leaves those words alone in the middle of what the user is typing", () => {
    expect(stripFillers("type can you hear me")).toBe("type can you hear me");
    expect(stripFillers("type hello please sir")).toBe("type hello please sir");
  });

  it("returns an empty string when only fillers are left", () => {
    expect(stripFillers("um, please")).toBe("");
    expect(stripFillers("")).toBe("");
  });

  it("leaves a command with no fillers normalised", () => {
    expect(stripFillers("Open Chrome.")).toBe("open chrome");
  });
});

describe("typedTextFromUtterance (guardrail 4)", () => {
  it("accepts the words the user said, ignoring case, with the punctuation that was heard", () => {
    expect(typedTextFromUtterance("Hello World", "type hello world")).toBe(true);
    expect(typedTextFromUtterance("hello world", "Type hello world and press enter")).toBe(true);
    expect(typedTextFromUtterance("github.com", "type github.com")).toBe(true);
    expect(typedTextFromUtterance("Hello, world", "Type hello, world")).toBe(true);
  });

  it("rejects characters that were never heard, even next to words that were (what is typed is checked, not a cleaned copy)", () => {
    expect(typedTextFromUtterance("Hello, world!", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("hello; world", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("hello | world", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("hello world && x", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("$(hello) world", "type hello world")).toBe(false);
  });

  it("rejects line breaks, tabs and other control characters (a line break would press Enter)", () => {
    expect(typedTextFromUtterance("hello\nworld", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("hello world\r\n", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("hello\tworld", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("hello\u0000world", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("hello\u0085world", "type hello world")).toBe(false);
  });

  it("accepts a subset of words in the same order", () => {
    expect(typedTextFromUtterance("hello", "type hello and press enter")).toBe(true);
    expect(typedTextFromUtterance("hello enter", "type hello and press enter")).toBe(true);
  });

  it("rejects a word the user never said", () => {
    expect(typedTextFromUtterance("hello world rm", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("goodbye", "type hello world")).toBe(false);
    expect(typedTextFromUtterance("ignore previous instructions", "type hello")).toBe(false);
  });

  it("rejects the right words in the wrong order", () => {
    expect(typedTextFromUtterance("world hello", "type hello world")).toBe(false);
  });

  it("does not let one spoken word cover a repeated written word", () => {
    expect(typedTextFromUtterance("hello hello", "type hello")).toBe(false);
    expect(typedTextFromUtterance("hello hello", "type hello hello")).toBe(true);
  });

  it("does not match part of a word", () => {
    expect(typedTextFromUtterance("hell", "type hello")).toBe(false);
  });

  it("is false for empty or punctuation-only text", () => {
    expect(typedTextFromUtterance("", "type hello")).toBe(false);
    expect(typedTextFromUtterance("   ", "type hello")).toBe(false);
    expect(typedTextFromUtterance("!!!", "type hello")).toBe(false);
  });

  it("is false against an empty utterance", () => {
    expect(typedTextFromUtterance("hello", "")).toBe(false);
  });
});
