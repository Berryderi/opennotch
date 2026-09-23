import { describe, expect, it } from "vitest";
import { normalise, splitItems } from "../src/core/text";

describe("splitItems", () => {
  it("splits the goal sentence into three items", () => {
    expect(splitItems("chrome on my school account, rocket league, and claude")).toEqual([
      "chrome on my school account",
      "rocket league",
      "claude",
    ]);
  });

  it("splits on and, &, + and then", () => {
    expect(splitItems("discord and spotify & steam + epic then claude")).toEqual([
      "discord", "spotify", "steam", "epic", "claude",
    ]);
  });

  it("does not split inside words", () => {
    expect(splitItems("android studio, brandy")).toEqual(["android studio", "brandy"]);
  });

  it("returns nothing for empty or separator-only input", () => {
    expect(splitItems("   ")).toEqual([]);
    expect(splitItems(" , and , ")).toEqual([]);
  });
});

describe("normalise", () => {
  it("lower-cases, collapses spaces and strips leading filler words", () => {
    expect(normalise("  Open   my  Rocket League ")).toBe("rocket league");
    expect(normalise("the car soccer game")).toBe("car soccer game");
    expect(normalise("COD")).toBe("cod");
  });
});
