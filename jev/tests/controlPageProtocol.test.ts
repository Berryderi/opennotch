import { describe, expect, it } from "vitest";
import {
  MAX_BADGES,
  MAX_BANNER_CHARS,
  MAX_LONG_PILL_CHARS,
  MAX_PILL_CHARS,
  parseControlDraw,
} from "../src/core/control/pageProtocol";

const rect = { x: 10, y: 20, w: 30, h: 40 };
const draw = { pill: { text: "Listening", tone: "idle" }, cue: null, badges: [], banner: null };

describe("parseControlDraw", () => {
  it("reads a quiet screen: no pill, nothing drawn", () => {
    const quiet = { pill: null, cue: null, badges: [], banner: null };
    expect(parseControlDraw(quiet)).toEqual(quiet);
  });

  it("reads a full picture", () => {
    const full = {
      pill: { text: "Opening chrome", tone: "doing" },
     
      cue: { rect, ms: 600, id: 4 },
      badges: [
        { n: 1, rect },
        { n: 2, rect: { x: -1920, y: 0, w: 5, h: 5 } },
      ],
      banner: "2",
    };
    expect(parseControlDraw(full)).toEqual(full);
  });

  it.each(["idle", "info", "doing", "ok", "warn"])("accepts the %s tone", (tone) => {
    expect(parseControlDraw({ ...draw, pill: { text: "x", tone } })?.pill?.tone).toBe(tone);
  });

  it("drops fields it does not know, at every level", () => {
    const parsed = parseControlDraw({
      ...draw,
      stray: 1,
      pill: { text: "x", tone: "ok", html: "<b>" },
      cue: { rect: { ...rect, z: 1 }, ms: 1, id: 1, more: 2 },
      badges: [{ n: 1, rect, label: "hi" }],
    });
    expect(parsed).toEqual({ ...draw, pill: { text: "x", tone: "ok" }, cue: { rect, ms: 1, id: 1 }, badges: [{ n: 1, rect }] });
  });

  it("accepts the longest pill and banner and refuses one more character", () => {
    expect(parseControlDraw({ ...draw, pill: { text: "a".repeat(MAX_PILL_CHARS), tone: "info" } })).not.toBeNull();
    expect(parseControlDraw({ ...draw, pill: { text: "a".repeat(MAX_PILL_CHARS + 1), tone: "info" } })).toBeNull();
    expect(parseControlDraw({ ...draw, banner: "b".repeat(MAX_BANNER_CHARS) })).not.toBeNull();
    expect(parseControlDraw({ ...draw, banner: "b".repeat(MAX_BANNER_CHARS + 1) })).toBeNull();
  });

  it("a long pill (the agent's answer or confirm) may hold up to MAX_LONG_PILL_CHARS; long is true or left out", () => {
    const long = { ...draw, pill: { text: "a".repeat(MAX_LONG_PILL_CHARS), tone: "ok", long: true } };
    expect(parseControlDraw(long)?.pill).toEqual({ text: "a".repeat(MAX_LONG_PILL_CHARS), tone: "ok", long: true });
    expect(parseControlDraw({ ...draw, pill: { text: "a".repeat(MAX_LONG_PILL_CHARS + 1), tone: "ok", long: true } })).toBeNull();
    expect(parseControlDraw({ ...draw, pill: { text: "a".repeat(MAX_PILL_CHARS + 1), tone: "ok", long: false } })).toBeNull();
    expect(parseControlDraw({ ...draw, pill: { text: "x", tone: "ok", long: "yes" } })).toBeNull();
    // A pill without it parses exactly as before: no long key at all.
    expect(parseControlDraw(draw)?.pill).toEqual({ text: "Listening", tone: "idle" });
    expect(MAX_LONG_PILL_CHARS).toBeGreaterThan(MAX_PILL_CHARS);
  });

  it("accepts the most badges and refuses one more", () => {
    const badges = (count: number) => Array.from({ length: count }, (_, i) => ({ n: i + 1, rect }));
    expect(parseControlDraw({ ...draw, badges: badges(MAX_BADGES) })?.badges).toHaveLength(MAX_BADGES);
    expect(parseControlDraw({ ...draw, badges: badges(MAX_BADGES + 1) })).toBeNull();
  });

  it.each([
    ["a non-object", "draw"],
    ["null", null],
    ["an unknown tone", { ...draw, pill: { text: "x", tone: "loud" } }],
    ["a pill without text", { ...draw, pill: { tone: "ok" } }],
    ["a non-string pill text", { ...draw, pill: { text: 5, tone: "ok" } }],
    ["a missing badges list", { pill: null, cue: null, banner: null }],
    ["badges that are not a list", { ...draw, badges: {} }],
    ["a badge without a rectangle", { ...draw, badges: [{ n: 1 }] }],
    ["badge number 0", { ...draw, badges: [{ n: 0, rect }] }],
    ["a fractional badge number", { ...draw, badges: [{ n: 1.5, rect }] }],
    ["a string badge number", { ...draw, badges: [{ n: "1", rect }] }],
    ["a negative rectangle size", { ...draw, badges: [{ n: 1, rect: { ...rect, w: -1 } }] }],
    ["a NaN coordinate", { ...draw, badges: [{ n: 1, rect: { ...rect, x: Number.NaN } }] }],
    ["a coordinate off any screen", { ...draw, cue: { rect: { ...rect, y: 5_000_000 }, ms: 600, id: 1 } }],
    ["a cue without an id", { ...draw, cue: { rect, ms: 600 } }],
    ["a fractional cue id", { ...draw, cue: { rect, ms: 600, id: 1.5 } }],
    ["a negative cue length", { ...draw, cue: { rect, ms: -1, id: 1 } }],
    ["a runaway cue length", { ...draw, cue: { rect, ms: 1e9, id: 1 } }],
    ["a numeric banner", { ...draw, banner: 2 }],
    ["an undefined banner", { pill: null, cue: null, badges: [] }],
  ])("refuses %s", (_what, raw) => {
    expect(parseControlDraw(raw)).toBeNull();
  });
});
