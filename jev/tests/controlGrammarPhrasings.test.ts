// Item 5 (2026-11-25): 32 ways the owner is likely to say things, with the path each must take. "grammar" means the
// fixed grammar acts at once with exactly these steps; "planner" means the local AI gets it (and the agent after a
// refusal); "agent" means it goes straight to the agent (files, a named close). `numbers`: number badges are showing,
// or an unsure "open" or a click is waiting for a numbered choice (the controller passes both as numbersShown).
import { describe, expect, it } from "vitest";
import { isFileRequest } from "../src/core/agent/router";
import { isRepeatRequest, parseCommand } from "../src/core/control/grammar";
import { namedCloseTarget } from "../src/core/control/planner";
import type { Step } from "../src/core/control/steps";

type Path = { path: "grammar"; steps: Step[] } | { path: "planner" } | { path: "agent" };

function pathOf(say: string, numbers: boolean): Path {
  const p = parseCommand(say, { screens: 2, head: false, numbersShown: numbers, awaitingConfirm: false });
  if (p?.kind === "steps") return { path: "grammar", steps: p.steps };
  if (isFileRequest(say) || namedCloseTarget(say) !== null) return { path: "agent" };
  return { path: "planner" };
}

const open = (what: string): Path => ({ path: "grammar", steps: [{ op: "open", what }] });
const pick = (n: number): Path => ({ path: "grammar", steps: [{ op: "clickNumber", n, button: "left" }] });
const NOTEPAD = open("notepad");

const CASES: [say: string, numbers: boolean, want: Path][] = [
  // Numbers, with badges or a numbered choice showing.
  ["click the second one", true, pick(2)],
  ["the second one", true, pick(2)],
  ["the first one", true, pick(1)],
  ["number two", true, pick(2)],
  ["two", true, pick(2)],
  ["second", true, pick(2)],
  ["click number twelve", true, pick(12)],
  ["click twelve", true, pick(12)],
  ["twenty one", true, pick(21)],
  ["the third one please", true, pick(3)],
  // Filler before or after a command.
  ["uh open notepad", false, NOTEPAD],
  ["um open notepad", false, NOTEPAD],
  ["uh, open notepad", false, NOTEPAD],
  ["can you open notepad please", false, NOTEPAD],
  ["could you please open notepad", false, NOTEPAD],
  ["please open notepad", false, NOTEPAD],
  ["hey open notepad", false, NOTEPAD],
  ["okay open notepad", false, NOTEPAD],
  ["open notepad, please", false, NOTEPAD],
  ["open notepad for me", false, NOTEPAD],
  ["can you please open notepad for me", false, NOTEPAD],
  ["open notepad thanks", false, NOTEPAD],
  ["open notepad thank you", false, NOTEPAD],
  ["so open notepad", false, NOTEPAD],
  ["would you open notepad", false, NOTEPAD],
  ["go ahead and open notepad", false, NOTEPAD],
  ["i want to open notepad", false, NOTEPAD],
  ["uh can you open spotify", false, open("spotify")],
  ["could you close this window", false, { path: "grammar", steps: [{ op: "window", action: "close" }] }],
  ["scroll down please", false, { path: "grammar", steps: [{ op: "scroll", direction: "down", amount: "normal" }] }],
  ["can you type hello", false, { path: "grammar", steps: [{ op: "type", text: "hello" }] }],
  // Typed words are never trimmed: only what comes before "type" is filler.
  ["please type thanks for me", false, { path: "grammar", steps: [{ op: "type", text: "thanks for me" }] }],
];

describe("32 likely phrasings take the right path", () => {
  it("has at least 30", () => expect(CASES.length).toBeGreaterThanOrEqual(30));
  for (const [say, numbers, want] of CASES) {
    it(`${numbers ? "[numbers showing] " : ""}${say}`, () => {
      expect(pathOf(say, numbers)).toEqual(want);
    });
  }

  it("without badges, 'the second one' is not a click on a thing called 'second one' by the grammar's number rule", () => {
    expect(pathOf("the second one", false)).toEqual({ path: "planner" });
  });

  it("'one' after an ordinal is dropped, but a number that ends in one stays that number", () => {
    expect(pathOf("twenty one", true)).toEqual(pick(21));
    expect(pathOf("the twenty first one", true)).toEqual(pick(21));
  });
});

describe("isRepeatRequest (item 6)", () => {
  it.each(["say that again", "can you say that again", "say it again please", "repeat that", "repeat", "what did you say", "show that again", "uh what was that", "come again"])("%s", (say) => {
    expect(isRepeatRequest(say)).toBe(true);
  });
  it.each(["say hello", "type say that again", "repeat the last command", "open notepad again", "again"])("not %s", (say) => {
    expect(isRepeatRequest(say)).toBe(false);
  });
});
