// Item 3 (2026-11-25): the name matcher on element lists scanned from real windows on this PC (Windows 11 Notepad
// without its tabs, Calculator), saved by clickGroundLive.test.ts. Each target must pick the element meant, except the
// listed misses, which only the model (or "show numbers") can settle.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { groundPrompt, matchByName } from "../src/core/control/ground";
import type { UiElement } from "../src/core/control/helper";
import { CLICK_TARGETS } from "./clickTargets";

const scans = JSON.parse(readFileSync(path.join(__dirname, "fixtures", "click-scans.json"), "utf8")) as Record<"notepad" | "calculator", UiElement[]>;

/** Symbol-only names: "the plus button" is Notepad's "Add New Tab"; "the menu" is Calculator's "Open Navigation". */
const KNOWN_MISSES = new Set(["the plus button", "the menu"]);

describe("name matching on real Notepad and Calculator scans", () => {
  for (const t of CLICK_TARGETS) {
    if (t.app === "explorer") continue;
    const elements = scans[t.app];
    it(`${t.app}: "${t.say}"${KNOWN_MISSES.has(t.say) ? " (known miss)" : ""}`, () => {
      const got = matchByName(t.say, elements);
      const picked = got.kind === "one" ? [elements[got.index]!] : got.kind === "many" ? got.indexes.map((i) => elements[i]!) : [];
      if (KNOWN_MISSES.has(t.say)) {
        expect(got.kind === "one" && t.want.test(elements[got.index]!.name)).toBe(false);
        return;
      }
      // A hit is one element, the one meant.
      expect(got.kind).toBe("one");
      expect(picked.map((e) => e.name)).toEqual([expect.stringMatching(t.want)]);
    });
  }

  it("a scroll bar's own buttons are never what 'back' or 'page down' means", () => {
    const els: UiElement[] = [
      { type: "Button", name: "Back by small amount", rect: { x: 0, y: 0, w: 10, h: 10 }, enabled: true, editable: false, password: false },
      { type: "Button", name: "Forward by large amount", rect: { x: 0, y: 20, w: 10, h: 10 }, enabled: true, editable: false, password: false },
    ];
    expect(matchByName("back", els)).toEqual({ kind: "none" });
    expect(matchByName("forward", els)).toEqual({ kind: "none" });
    // Said in full, it is still found.
    expect(matchByName("back by small amount", els)).toEqual({ kind: "one", index: 0, by: "name" });
  });

  it("the model is not shown a scroll bar's parts either (live: it picked 'Back by small amount' for 'back')", () => {
    const els: UiElement[] = [
      { type: "Button", name: "Back by small amount", rect: { x: 0, y: 0, w: 10, h: 10 }, enabled: true, editable: false, password: false },
      { type: "Button", name: "New", rect: { x: 0, y: 20, w: 10, h: 10 }, enabled: true, editable: false, password: false },
    ];
    expect(groundPrompt("back", els).listed).toEqual([1]);
    expect(groundPrompt("back by small amount", els).listed).toEqual([0, 1]);
  });

  it("a bare 'menu' never means the title bar's System menu (it is in every window)", () => {
    expect(matchByName("the menu", scans.calculator)).toEqual({ kind: "none" });
    const system = scans.calculator.findIndex((e) => e.name === "System");
    expect(matchByName("system", scans.calculator)).toEqual({ kind: "one", index: system, by: "name" });
  });

  it("spoken aliases only when the words as said find nothing: two 'Point' names stay a choice", () => {
    const b = (name: string, y: number): UiElement => ({ type: "Button", name, rect: { x: 0, y, w: 10, h: 10 }, enabled: true, editable: false, password: false });
    expect(matchByName("point", [b("Point A", 0), b("Point B", 20), b("Decimal separator", 40)])).toEqual({ kind: "many", indexes: [0, 1] });
  });
});
