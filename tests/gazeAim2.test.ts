import { describe, expect, it } from "vitest";
import {
  AIM2_SIZES,
  AIM2_TARGETS,
  AIM2_TIMEOUT_MS,
  aim2FileName,
  aimButtons,
  Aim2Run,
  parseAimClicked,
  parseAimKey,
  pickAim2Targets,
  summariseAim2,
  type Aim2TargetResult,
} from "../src/core/gaze/aim2";

const DISPLAYS = [
  { id: 1, w: 1920, h: 1080 },
  { id: 2, w: 1920, h: 1080 },
];
const buttons = aimButtons(DISPLAYS);

describe("aimButtons", () => {
  it("puts nine 3 × 3 clusters on every display, sizes cycling 24/32/48, ids unique and in order", () => {
    expect(buttons).toHaveLength(2 * 9 * 9);
    expect(buttons.map((b) => b.id)).toEqual(buttons.map((_, i) => i));
    for (const size of AIM2_SIZES) expect(buttons.filter((b) => b.size === size)).toHaveLength(2 * 3 * 9);
  });

  it("keeps every button inside its window, clear of an 80 px margin", () => {
    for (const b of buttons) {
      expect(b.x).toBeGreaterThanOrEqual(80);
      expect(b.y).toBeGreaterThanOrEqual(80);
      expect(b.x + b.size).toBeLessThanOrEqual(1920 - 80);
      expect(b.y + b.size).toBeLessThanOrEqual(1080 - 80);
    }
  });

  it("spaces neighbours 8 px apart, like a toolbar", () => {
    const [a, b] = buttons.filter((x) => x.display === 1 && x.cluster === 0);
    expect(b!.x - (a!.x + a!.size)).toBe(8);
  });
});

describe("pickAim2Targets", () => {
  it("picks nine different buttons, three of each size, on both displays", () => {
    for (const run of [1, 2, 3]) {
      const targets = pickAim2Targets(buttons, run);
      expect(targets).toHaveLength(AIM2_TARGETS);
      expect(new Set(targets).size).toBe(AIM2_TARGETS);
      for (const size of AIM2_SIZES) expect(targets.filter((t) => buttons[t]!.size === size)).toHaveLength(3);
      expect(new Set(targets.map((t) => buttons[t]!.display))).toEqual(new Set([1, 2]));
    }
  });

  it("is the same for the same run and differs between runs", () => {
    expect(pickAim2Targets(buttons, 1)).toEqual(pickAim2Targets(buttons, 1));
    expect(pickAim2Targets(buttons, 1)).not.toEqual(pickAim2Targets(buttons, 2));
  });
});

describe("Aim2Run", () => {
  it("scores hits, wrong buttons and time-outs, and counts cancelled cues per target", () => {
    const targets = pickAim2Targets(buttons, 1).slice(0, 3);
    const run = new Aim2Run(buttons, targets);
    run.show(1000);
    run.cancelled();
    run.clicked(targets[0]!, 2500);
    run.show(3000);
    run.clicked(targets[0]!, 3400);
    run.show(4000);
    run.timedOut();
    expect(run.done).toBe(true);
    expect(run.current()).toBeNull();
    expect(run.results).toEqual([
      { target: targets[0], display: buttons[targets[0]!]!.display, size: buttons[targets[0]!]!.size, hit: true, clicked: targets[0], ms: 1500, timedOut: false, cancels: 1 },
      { target: targets[1], display: buttons[targets[1]!]!.display, size: buttons[targets[1]!]!.size, hit: false, clicked: targets[0], ms: 400, timedOut: false, cancels: 0 },
      { target: targets[2], display: buttons[targets[2]!]!.display, size: buttons[targets[2]!]!.size, hit: false, clicked: null, ms: null, timedOut: true, cancels: 0 },
    ]);
  });

  it("clamps a click that lands just after the time-out to the time-out", () => {
    const run = new Aim2Run(buttons, [0]);
    run.show(0);
    run.clicked(0, AIM2_TIMEOUT_MS + 30);
    expect(run.results[0]!.ms).toBe(AIM2_TIMEOUT_MS);
  });

  it("ignores anything after the run is over", () => {
    const run = new Aim2Run(buttons, [0]);
    run.show(0);
    run.clicked(0, 100);
    run.clicked(0, 200);
    run.timedOut();
    expect(run.results).toHaveLength(1);
  });
});

describe("summariseAim2", () => {
  it("counts hits overall and by size, with v1's median (the upper middle of the hit times)", () => {
    const r = (size: number, hit: boolean, ms: number | null): Aim2TargetResult => ({ target: 0, display: 1, size, hit, clicked: hit ? 0 : ms === null ? null : 1, ms, timedOut: ms === null, cancels: 0 });
    const summary = summariseAim2([r(24, true, 1200), r(24, false, 900), r(32, true, 800), r(48, true, 2000), r(48, false, null)]);
    expect(summary).toEqual({ hits: "3/5", medianHitMs: 1200, wrong: 1, timedOut: 1, bySize: { "24": "1/2", "32": "1/1", "48": "1/2" } });
  });
});

describe("page messages", () => {
  it("reads the test's keys and nothing else", () => {
    expect(parseAimKey({ key: "space" })).toBe("space");
    expect(parseAimKey({ key: "enter" })).toBeNull();
    expect(parseAimKey("space")).toBeNull();
  });

  it("accepts a click only on a button that window shows", () => {
    const ids = new Set([3, 4]);
    expect(parseAimClicked({ id: 4 }, ids)).toBe(4);
    expect(parseAimClicked({ id: 5 }, ids)).toBeNull();
    expect(parseAimClicked({ id: "4" }, ids)).toBeNull();
  });

  it("names the saved file after the time, with no ':' or '.'", () => {
    expect(aim2FileName(new Date("2026-09-30T10:11:12.345Z"))).toBe("gaze-aim2-2026-09-30T10-11-12-345Z.json");
  });
});
