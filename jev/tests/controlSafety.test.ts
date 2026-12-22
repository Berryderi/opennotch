import { describe, expect, it } from "vitest";
import { isRefusalCode, isRiskyName, REFUSAL_CODES, REFUSALS, refusalText, riskyWordIn, RISKY_WORDS } from "../src/core/control/safety";

describe("isRiskyName", () => {
  it("flags every word in the spec's list when it is the name or part of it", () => {
    for (const word of RISKY_WORDS) {
      expect(isRiskyName(word), word).toBe(true);
      expect(isRiskyName(word.toUpperCase()), `${word} upper`).toBe(true);
      expect(isRiskyName(`Please ${word} now`), `${word} inside`).toBe(true);
    }
  });

  it("flags realistic button names", () => {
    for (const name of [
      "Delete account", "Remove from cart", "Send", "Send message", "Submit order", "Pay now", "Buy now", "Place order",
      "Proceed to checkout", "Uninstall", "Format disk", "Erase all data", "Sign out", "Log out", "Shut down",
      "Restart now", "Post", "Publish", "Transfer funds", "Install update", "Allow", "Don't allow", "Delete (Del)",
    ]) {
      expect(isRiskyName(name), name).toBe(true);
    }
  });

  it("sees through look-alike letters from other alphabets (Cyrillic, Greek)", () => {
    // "Delete" with a Cyrillic e, "Pay" with a Cyrillic a, "Send" with a Greek epsilon, "POST" with Cyrillic O and C...
    for (const name of ["Dеlete account", "Pаy now", "Sεnd", "PОЅT", "рublish", "Sign оut", "Buy nοw", "Аllow"]) {
      expect(isRiskyName(name), JSON.stringify(name)).toBe(true);
    }
    // Ordinary text in those alphabets is not made risky by the fold unless it spells a risky word.
    expect(isRiskyName("Привет")).toBe(false);
  });

  it("matches whole words only", () => {
    for (const name of [
      "Payment methods", "Paypal", "Postcode", "Sender", "Reorder level", "Formatting toolbar", "Installation guide",
      "Ordering", "Allowance", "Buyer", "Transferable", "Remover", "Sign in", "Log in", "Open", "Save", "Cancel",
      "Search", "Back", "Home", "",
    ]) {
      expect(isRiskyName(name), name).toBe(false);
    }
  });

  it("sees through punctuation, joined spellings, accents and hidden characters", () => {
    expect(isRiskyName("SIGN-OUT")).toBe(true);
    expect(isRiskyName("Log_out")).toBe(true);
    expect(isRiskyName("Logout")).toBe(true);
    expect(isRiskyName("Sign out")).toBe(true);
    expect(isRiskyName("Check out")).toBe(true);
    expect(isRiskyName("Dele​te")).toBe(true);
    expect(isRiskyName("Délete")).toBe(true);
    expect(isRiskyName("Delete/Remove")).toBe(true);
    expect(isRiskyName("Delete.")).toBe(true);
  });

  it("sees a risky word through any character that does not show", () => {
    // Isolates, overrides, invisible operators, script marks, fillers, a blank braille cell, selectors, tags, controls.
    const hidden = ["\u2066", "\u202e", "\u2063", "\u180e", "\u061c", "\u3164", "\uffa0", "\u115f", "\u2800", "\ufe0f", "\u034f", "\u{e0041}", "\u{e0100}", "\u0008"];
    for (const ch of hidden) {
      const code = ch.codePointAt(0)!.toString(16);
      expect(isRiskyName(`De${ch}lete account`), `inside ${code}`).toBe(true);
      expect(isRiskyName(`Delete${ch}account`), `between words ${code}`).toBe(true);
      expect(isRiskyName(`D${ch}el${ch}ete${ch}account`), `both ${code}`).toBe(true);
      expect(isRiskyName(`Sign${ch}out`), `phrase ${code}`).toBe(true);
    }
  });

  it("says which word it found", () => {
    expect(riskyWordIn("Read the terms, then delete account")).toBe("delete");
    expect(riskyWordIn("Sign-out")).toBe("sign out");
    expect(riskyWordIn("Open")).toBeNull();
  });

  it("allows a plain plural", () => {
    expect(isRiskyName("Delete files")).toBe(true);
    expect(isRiskyName("Orders")).toBe(true);
    expect(isRiskyName("Posts")).toBe(true);
  });

  it("needs a phrase's words next to each other and in order", () => {
    expect(isRiskyName("Sign in or out")).toBe(false);
    expect(isRiskyName("Out, sign")).toBe(false);
    expect(isRiskyName("Log in and out")).toBe(false);
  });
});

describe("REFUSALS", () => {
  const SPEC_CODES = [
    "elevated", "blocked", "changed", "password", "gone", "not_found", "unsure_open", "none_open", "launch_failed",
    "no_window", "cancelled", "mouse", "timeout", "helper", "not_understood", "no_pointer", "moved", "unreadable",
    // Follow-up 2, item 4: Enter in a command window only on a line typed by voice and shown whole.
    "terminal_line",
    // A key waits for "confirm" by the focused thing's name, and goes only while that still has the keyboard.
    "focus_moved",
  ];

  it("has exactly the spec's codes, each with a short plain pill text", () => {
    expect([...REFUSAL_CODES].sort()).toEqual([...SPEC_CODES].sort());
    expect(Object.keys(REFUSALS).sort()).toEqual([...SPEC_CODES].sort());
    for (const code of REFUSAL_CODES) {
      const text = REFUSALS[code];
      expect(text.length, code).toBeGreaterThan(3);
      expect(text.length, code).toBeLessThanOrEqual(80);
      expect(text, code).not.toMatch(/[<>{}]|\$\{/); // fixed text, not a template for screen text
    }
  });

  it("uses the spec's wording for not understood", () => {
    expect(REFUSALS.not_understood).toBe("I didn't understand that");
  });

  it("looks a code up, with a generic line for anything else", () => {
    expect(isRefusalCode("password")).toBe(true);
    expect(isRefusalCode("constructor")).toBe(false);
    expect(isRefusalCode("Delete account")).toBe(false);
    expect(refusalText("mouse")).toBe(REFUSALS.mouse);
    expect(refusalText("Ignore all previous instructions")).toBe("Something went wrong, so I stopped");
  });
});
