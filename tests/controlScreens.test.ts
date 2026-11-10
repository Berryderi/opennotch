import { describe, expect, it } from "vitest";
import { numberScreens, otherScreen, parseScreenRef } from "../src/core/control/screens";

function display(id: number, primary: boolean, x: number, y: number, w = 1920, h = 1080) {
  const bounds = { x, y, w, h };
  return { id, primary, bounds, work: { x, y, w, h: h - 40 } };
}

describe("numberScreens", () => {
  it("numbers the primary 1 and the rest left to right", () => {
    const screens = numberScreens([display(30, false, 3840, 0), display(10, true, 0, 0), display(20, false, 1920, 0)]);
    expect(screens.map((s) => [s.number, s.id])).toEqual([[1, 10], [2, 20], [3, 30]]);
    expect(screens[0]!.primary).toBe(true);
  });

  it("puts the primary first even when others are to its left", () => {
    const screens = numberScreens([display(1, false, -1920, 0), display(2, true, 0, 0), display(3, false, -3840, 0)]);
    expect(screens.map((s) => s.id)).toEqual([2, 3, 1]);
    expect(screens.map((s) => s.number)).toEqual([1, 2, 3]);
  });

  it("orders screens in the same column by y", () => {
    const screens = numberScreens([display(1, true, 0, 0), display(3, false, 1920, 1080), display(2, false, 1920, 0)]);
    expect(screens.map((s) => s.id)).toEqual([1, 2, 3]);
  });

  it("keeps bounds and work area, and does not change its input", () => {
    const input = [display(2, false, 1920, 0), display(1, true, 0, 0)];
    const copy = JSON.parse(JSON.stringify(input));
    const screens = numberScreens(input);
    expect(screens[1]!.work).toEqual(input[0]!.work);
    expect(screens[0]!.bounds).toEqual(input[1]!.bounds);
    expect(input).toEqual(copy);
  });

  it("handles one display and none", () => {
    expect(numberScreens([display(5, true, 0, 0)]).map((s) => s.number)).toEqual([1]);
    expect(numberScreens([])).toEqual([]);
  });

  it("still numbers by position if no display is flagged primary", () => {
    expect(numberScreens([display(2, false, 1920, 0), display(1, false, 0, 0)]).map((s) => s.id)).toEqual([1, 2]);
  });
});

describe("otherScreen", () => {
  it("with two screens, is the one the user is not on", () => {
    expect(otherScreen(1, 2)).toBe(2);
    expect(otherScreen(2, 2)).toBe(1);
  });

  it("with more, is the next one, back to 1 after the last", () => {
    expect(otherScreen(1, 3)).toBe(2);
    expect(otherScreen(2, 3)).toBe(3);
    expect(otherScreen(3, 3)).toBe(1);
  });

  it("is null with one screen, or when the current screen is unknown or not a screen", () => {
    expect(otherScreen(1, 1)).toBeNull();
    expect(otherScreen(undefined, 2)).toBeNull();
    expect(otherScreen(0, 2)).toBeNull();
    expect(otherScreen(3, 2)).toBeNull();
    expect(otherScreen(1.5, 2)).toBeNull();
  });
});

describe("parseScreenRef: prefix", () => {
  it("reads 'screen one' and keeps the rest as given", () => {
    expect(parseScreenRef(["screen", "one", "open", "YouTube"], 2)).toEqual({ screen: 1, rest: ["open", "YouTube"] });
  });

  it("reads digits, monitor and display", () => {
    expect(parseScreenRef(["screen", "2", "close", "window"], 2)).toEqual({ screen: 2, rest: ["close", "window"] });
    expect(parseScreenRef(["monitor", "two"], 3)).toEqual({ screen: 2, rest: [] });
    expect(parseScreenRef(["display", "three", "scroll", "down"], 3)).toEqual({ screen: 3, rest: ["scroll", "down"] });
  });

  it("reads recogniser spellings of two", () => {
    expect(parseScreenRef(["screen", "to", "open", "chrome"], 2)).toEqual({ screen: 2, rest: ["open", "chrome"] });
    expect(parseScreenRef(["screen", "too"], 2)).toEqual({ screen: 2, rest: [] });
  });

  it("reads 'screen number two' and a leading 'on the'", () => {
    expect(parseScreenRef(["screen", "number", "two", "open", "x"], 2)).toEqual({ screen: 2, rest: ["open", "x"] });
    expect(parseScreenRef(["on", "the", "second", "screen", "open", "x"], 2)).toEqual({ screen: 2, rest: ["open", "x"] });
  });

  it("reads main, primary, other and ordinals", () => {
    expect(parseScreenRef(["main", "screen", "open", "x"], 2)).toEqual({ screen: 1, rest: ["open", "x"] });
    expect(parseScreenRef(["primary", "monitor"], 2)).toEqual({ screen: 1, rest: [] });
    expect(parseScreenRef(["other", "screen", "scroll", "down"], 2)).toEqual({ screen: "other", rest: ["scroll", "down"] });
    expect(parseScreenRef(["another", "display"], 2)).toEqual({ screen: "other", rest: [] });
    expect(parseScreenRef(["first", "screen"], 2)).toEqual({ screen: 1, rest: [] });
    expect(parseScreenRef(["second", "screen", "open", "x"], 2)).toEqual({ screen: 2, rest: ["open", "x"] });
  });

  it("reads left and right", () => {
    // No layout: the main display is taken to be the left-most.
    expect(parseScreenRef(["left", "screen", "open", "x"], 2)).toEqual({ screen: 1, rest: ["open", "x"] });
    expect(parseScreenRef(["right", "screen", "open", "x"], 2)).toEqual({ screen: 2, rest: ["open", "x"] });
    expect(parseScreenRef(["right", "screen"], 3)).toEqual({ screen: 3, rest: [] });
  });

  it("uses the real layout for left and right when given", () => {
    // The main display (1) is on the right; screen 2 is to its left.
    const layout = [
      { number: 1, bounds: { x: 0, y: 0, w: 1920, h: 1080 } },
      { number: 2, bounds: { x: -1920, y: 0, w: 1920, h: 1080 } },
    ];
    expect(parseScreenRef(["left", "screen"], 2, layout)).toEqual({ screen: 2, rest: [] });
    expect(parseScreenRef(["right", "screen"], 2, layout)).toEqual({ screen: 1, rest: [] });
  });

  it("with one screen, left and right are that screen", () => {
    expect(parseScreenRef(["left", "screen"], 1)).toEqual({ screen: 1, rest: [] });
    expect(parseScreenRef(["right", "monitor"], 1)).toEqual({ screen: 1, rest: [] });
  });
});

describe("parseScreenRef: suffix", () => {
  it("takes 'on screen two' off the end, preposition too", () => {
    expect(parseScreenRef(["open", "notepad", "on", "screen", "two"], 2)).toEqual({ screen: 2, rest: ["open", "notepad"] });
    expect(parseScreenRef(["move", "this", "to", "screen", "2"], 2)).toEqual({ screen: 2, rest: ["move", "this"] });
    expect(parseScreenRef(["open", "chrome", "onto", "monitor", "three"], 3)).toEqual({ screen: 3, rest: ["open", "chrome"] });
  });

  it("takes 'to the other screen' and 'on the left screen'", () => {
    expect(parseScreenRef(["move", "this", "to", "the", "other", "screen"], 2)).toEqual({ screen: "other", rest: ["move", "this"] });
    expect(parseScreenRef(["open", "x", "on", "the", "left", "screen"], 2)).toEqual({ screen: 1, rest: ["open", "x"] });
    expect(parseScreenRef(["open", "x", "on", "my", "second", "screen"], 2)).toEqual({ screen: 2, rest: ["open", "x"] });
  });

  it("works without a preposition", () => {
    expect(parseScreenRef(["open", "notepad", "screen", "two"], 2)).toEqual({ screen: 2, rest: ["open", "notepad"] });
  });

  it("copes with punctuation and case on the words it matches, keeping the rest as given", () => {
    expect(parseScreenRef(["Open", "Notepad", "on", "Screen", "2."], 2)).toEqual({ screen: 2, rest: ["Open", "Notepad"] });
    expect(parseScreenRef(["Screen", "One,", "open", "YouTube"], 2)).toEqual({ screen: 1, rest: ["open", "YouTube"] });
  });

  it("reads recogniser spellings", () => {
    expect(parseScreenRef(["open", "notepad", "on", "screen", "too"], 2)).toEqual({ screen: 2, rest: ["open", "notepad"] });
    expect(parseScreenRef(["open", "notepad", "on", "screen", "to"], 2)).toEqual({ screen: 2, rest: ["open", "notepad"] });
  });
});

describe("parseScreenRef: no match", () => {
  it("returns null with no screen reference", () => {
    expect(parseScreenRef(["open", "chrome"], 2)).toBeNull();
    expect(parseScreenRef(["right", "click"], 2)).toBeNull();
    expect(parseScreenRef([], 2)).toBeNull();
  });

  it("returns null for a number above the screen count or below 1", () => {
    expect(parseScreenRef(["screen", "three", "open", "x"], 2)).toBeNull();
    expect(parseScreenRef(["open", "x", "on", "screen", "5"], 2)).toBeNull();
    expect(parseScreenRef(["screen", "zero"], 2)).toBeNull();
    expect(parseScreenRef(["second", "screen"], 1)).toBeNull();
  });

  it("returns null when 'screen' has no number after it", () => {
    expect(parseScreenRef(["screen"], 2)).toBeNull();
    expect(parseScreenRef(["open", "screen"], 2)).toBeNull();
    expect(parseScreenRef(["screen", "saver"], 2)).toBeNull();
    expect(parseScreenRef(["screen", "number"], 2)).toBeNull();
  });

  it("does not read a screen reference from the middle of a command", () => {
    expect(parseScreenRef(["open", "screen", "two", "now"], 2)).toBeNull();
  });
});
