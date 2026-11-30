import { describe, expect, it } from "vitest";
import { dice, fuzzyRank, fuzzyScore } from "../src/core/fuzzy";

describe("fuzzy", () => {
  it("scores exact names 1, prefixes and whole words 0.85", () => {
    expect(fuzzyScore("discord", "Discord")).toBe(1);
    expect(fuzzyScore("gmail", "Website: Gmail")).toBe(1);
    expect(fuzzyScore("rocket", "Rocket League")).toBe(0.85);
    expect(fuzzyScore("school", "Chrome – school (mvsb.ca)")).toBe(0.85);
  });

  it("uses bigram similarity for typos", () => {
    expect(dice("night", "nacht")).toBe(0.25);
    expect(fuzzyRank("spotfy", ["Steam", "Spotify"])[0]!.label).toBe("Spotify");
  });

  it("scores a name's initials like a whole word", () => {
    expect(fuzzyScore("cod", "Call of Duty")).toBe(0.85);
    expect(fuzzyScore("vsc", "Visual Studio Code")).toBe(0.85);
    expect(fuzzyScore("CoD", "Call of Duty")).toBe(0.85);
  });

  it("does not treat a real word or a one-word name as initials", () => {
    expect(fuzzyScore("rl", "Rocket League")).toBeLessThan(0.85);
    expect(fuzzyScore("cd", "Call of Duty")).toBeLessThan(0.85);
  });

  it("reads two letters as a two-word name's initials", () => {
    expect(fuzzyScore("rl", "Rocket League")).toBe(0.8);
    expect(fuzzyScore("gd", "Geometry Dash")).toBe(0.8);
  });

  it("reads a short query as an abbreviation: in order, from the name's first letter, below a prefix match", () => {
    const dc = fuzzyScore("dc", "Discord");
    const ppt = fuzzyScore("ppt", "PowerPoint");
    for (const score of [dc, ppt]) {
      expect(score).toBeGreaterThanOrEqual(0.6);
      expect(score).toBeLessThan(0.8);
    }
  });

  it("scores an abbreviation lower when it leans on vowels inside words", () => {
    expect(fuzzyScore("dio", "Discord")).toBeLessThan(0.6);
  });

  it("finds no abbreviation when the first letter or the order is wrong, or the query is long", () => {
    expect(fuzzyScore("dc", "Code")).toBeLessThan(0.6);
    expect(fuzzyScore("cd", "Discord")).toBeLessThan(0.6);
    expect(fuzzyScore("zzkx", "Roblox")).toBeLessThan(0.6);
    expect(fuzzyScore("dscrd", "Discord")).toBeGreaterThanOrEqual(0.6);
    expect(fuzzyScore("vsdcod", "Visual Studio Code")).toBeLessThan(0.6);
  });

  it("reads abbreviations against a page's title, not the word \"Page\"", () => {
    expect(fuzzyScore("ppt", "Page: Homepage - COURSE-CHARLIE-English-Harper")).toBeLessThan(0.6);
    expect(fuzzyScore("gm", "Page: Grades - Math")).toBe(0.8);
  });

  it("scores empty queries 0", () => {
    expect(fuzzyScore("  ", "Discord")).toBe(0);
  });
});
