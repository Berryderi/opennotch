import { describe, expect, it } from "vitest";
import {
  AIM_TARGETS,
  AIM_TIMEOUT_MS,
  AimFocus,
  aimKeyAction,
  aimResultFileName,
  aimTargetResult,
  checkAimResult,
  parseAimResult,
  pickTargets,
  summarise,
  type AimTargetResult,
} from "../src/core/gaze/aim";
import type { DesktopIcon } from "../src/core/gaze/icons";

const icon = (x: number, y: number, name = `icon ${x},${y}`): DesktopIcon => ({ name, path: `C:\\Users\\user\\Desktop\\${name}.lnk`, x, y, w: 48, h: 48 });

/** A 4-column × 6-row desktop grid, handed over column by column from the right (not in sorted order). */
const GRID: DesktopIcon[] = [];
for (let col = 3; col >= 0; col--) for (let row = 0; row < 6; row++) GRID.push(icon(40 + col * 100, 40 + row * 100));

describe("pickTargets", () => {
  it("spreads nine targets over the icons sorted by x then y, from the first to the last", () => {
    const targets = pickTargets(GRID, AIM_TARGETS);
    expect(targets).toHaveLength(AIM_TARGETS);
    expect(new Set(targets).size).toBe(AIM_TARGETS);
    const sorted = [...GRID].sort((a, b) => a.x - b.x || a.y - b.y);
    // The probe's spacing: sorted[round(k * (n - 1) / (count - 1))].
    const expected = Array.from({ length: AIM_TARGETS }, (_, k) => GRID.indexOf(sorted[Math.round((k * (sorted.length - 1)) / (AIM_TARGETS - 1))]!));
    expect(targets).toEqual(expected);
    // Indexes into the icons as given: the top-left icon first, the bottom-right last.
    expect(GRID[targets[0]!]).toMatchObject({ x: 40, y: 40 });
    expect(GRID[targets.at(-1)!]).toMatchObject({ x: 340, y: 540 });
  });

  it("with fewer icons than targets, uses every icon once, in sorted order", () => {
    const icons = [icon(300, 40), icon(40, 140), icon(40, 40)];
    expect(pickTargets(icons, AIM_TARGETS)).toEqual([2, 1, 0]);
  });

  it("one icon, and none", () => {
    expect(pickTargets([icon(40, 40)], AIM_TARGETS)).toEqual([0]);
    expect(pickTargets([], AIM_TARGETS)).toEqual([]);
  });
});

const hit = (target: number, ms: number): AimTargetResult => ({ target, hit: true, ms, timedOut: false });
const wrong = (target: number, ms: number): AimTargetResult => ({ target, hit: false, ms, timedOut: false });
const timedOut = (target: number): AimTargetResult => ({ target, hit: false, ms: null, timedOut: true });

describe("summarise", () => {
  it("counts hits, wrong icons and time-outs; the median is over hits only", () => {
    const results = [hit(0, 3000), wrong(1, 500), hit(2, 1000), timedOut(3), hit(4, 2000)];
    expect(summarise(results, 0)).toEqual({ hits: "3/5", medianHitMs: 2000, wrongIcon: 1, timedOut: 1, focusLost: 0 });
  });

  it("an even number of hits takes the upper middle (the probe's hitTimes[floor(n/2)])", () => {
    const results = [hit(0, 1000), hit(1, 4000), hit(2, 2000), hit(3, 3000)];
    expect(summarise(results, 2).medianHitMs).toBe(3000);
    expect(summarise(results, 2).focusLost).toBe(2);
  });

  it("no hits: no median", () => {
    expect(summarise([timedOut(0), wrong(1, 700)], 0)).toEqual({ hits: "0/2", medianHitMs: null, wrongIcon: 1, timedOut: 1, focusLost: 0 });
  });
});

describe("aimTargetResult", () => {
  it("a Space press with the target highlighted is a hit, timed to the whole millisecond", () => {
    expect(aimTargetResult(4, 4, 2766.6)).toEqual({ target: 4, hit: true, ms: 2767, timedOut: false });
  });

  it("a Space press on another icon, or with nothing highlighted, is a wrong icon", () => {
    expect(aimTargetResult(4, 3, 1200)).toEqual({ target: 4, hit: false, ms: 1200, timedOut: false });
    expect(aimTargetResult(4, -1, 1200)).toEqual({ target: 4, hit: false, ms: 1200, timedOut: false });
  });

  it("a press that lands just after the deadline (input runs before a due timer) counts at the limit, not over it", () => {
    expect(aimTargetResult(4, 4, AIM_TIMEOUT_MS + 37.2)).toEqual({ target: 4, hit: true, ms: AIM_TIMEOUT_MS, timedOut: false });
    expect(aimTargetResult(4, 4, AIM_TIMEOUT_MS - 0.4)).toEqual({ target: 4, hit: true, ms: AIM_TIMEOUT_MS, timedOut: false });
  });

  it("no press is a time-out, whatever is highlighted", () => {
    expect(aimTargetResult(4, 4, null)).toEqual({ target: 4, hit: false, ms: null, timedOut: true });
  });
});

describe("aimResultFileName", () => {
  it("is the ISO time with ':' and '.' replaced, so it is a valid Windows file name", () => {
    expect(aimResultFileName(new Date("2026-09-27T08:15:30.123Z"))).toBe("gaze-aim-2026-09-27T08-15-30-123Z.json");
  });
});

describe("parseAimResult", () => {
  const targets = [2, 0, 1];
  const results = [hit(2, 2500), wrong(0, 900), timedOut(1)];
  const valid = { summary: summarise(results, 1), results };

  it("accepts a well-formed result whose targets and summary match", () => {
    expect(parseAimResult(valid, targets)).toEqual(valid);
  });

  it("accepts a press at exactly the time limit", () => {
    const atLimit = [hit(2, AIM_TIMEOUT_MS), results[1]!, results[2]!];
    expect(parseAimResult({ summary: summarise(atLimit, 1), results: atLimit }, targets)).not.toBeNull();
    const over = [hit(2, AIM_TIMEOUT_MS + 1), results[1]!, results[2]!];
    expect(parseAimResult({ summary: summarise(over, 1), results: over }, targets)).toBeNull();
  });

  it("says why it refused, by field and position only (never the page's text)", () => {
    expect(checkAimResult(valid, targets)).toEqual({ ok: true, result: valid });
    expect(checkAimResult({ ...valid, icons: [] }, targets)).toEqual({ ok: false, reason: "shape" });
    expect(checkAimResult(valid, [0, 1, 2])).toEqual({ ok: false, reason: "entry", index: 0 });
    expect(checkAimResult({ summary: summarise(results.slice(0, 2), 1), results: results.slice(0, 2) }, targets)).toEqual({ ok: false, reason: "count" });
    const late = [results[0]!, results[1]!, { ...results[2]!, name: "C:\\Users\\x" }];
    expect(checkAimResult({ summary: valid.summary, results: late }, targets)).toEqual({ ok: false, reason: "entry", index: 2 });
    expect(checkAimResult({ ...valid, summary: { ...valid.summary, hits: "3/3" } }, targets)).toEqual({ ok: false, reason: "summary" });
  });

  it("rejects names, paths or any other extra field", () => {
    expect(parseAimResult({ ...valid, results: [{ ...results[0], name: "Notes" }, results[1], results[2]] }, targets)).toBeNull();
    expect(parseAimResult({ ...valid, results: [{ ...results[0], path: "C:\\x.lnk" }, results[1], results[2]] }, targets)).toBeNull();
    expect(parseAimResult({ ...valid, summary: { ...valid.summary, name: "Notes" } }, targets)).toBeNull();
    expect(parseAimResult({ ...valid, icons: [] }, targets)).toBeNull();
  });

  it("rejects targets other than the ones main would pick, or a different count", () => {
    expect(parseAimResult(valid, [0, 1, 2])).toBeNull();
    expect(parseAimResult({ summary: summarise(results.slice(0, 2), 1), results: results.slice(0, 2) }, targets)).toBeNull();
    expect(parseAimResult({ summary: summarise([], 0), results: [] }, [])).toBeNull();
  });

  it("rejects a summary that does not follow from the results", () => {
    expect(parseAimResult({ ...valid, summary: { ...valid.summary, hits: "3/3" } }, targets)).toBeNull();
    expect(parseAimResult({ ...valid, summary: { ...valid.summary, medianHitMs: 100 } }, targets)).toBeNull();
    expect(parseAimResult({ ...valid, summary: { ...valid.summary, focusLost: -1 } }, targets)).toBeNull();
    expect(parseAimResult({ ...valid, summary: { ...valid.summary, focusLost: 0.5 } }, targets)).toBeNull();
  });

  it.each([
    ["hit and timed out", { target: 2, hit: true, ms: null, timedOut: true }],
    ["timed out with a time", { target: 2, hit: false, ms: 900, timedOut: true }],
    ["pressed without a time", { target: 2, hit: true, ms: null, timedOut: false }],
    ["over the time limit", { target: 2, hit: true, ms: AIM_TIMEOUT_MS + 1, timedOut: false }],
    ["negative time", { target: 2, hit: true, ms: -5, timedOut: false }],
    ["fractional time", { target: 2, hit: true, ms: 12.5, timedOut: false }],
    ["hit not a boolean", { target: 2, hit: "yes", ms: 900, timedOut: false }],
    ["target not an integer", { target: "2", hit: true, ms: 900, timedOut: false }],
  ])("rejects a malformed entry: %s", (_label, entry) => {
    const bad = [entry, results[1], results[2]] as AimTargetResult[];
    // The summary follows from the bad entries, so only the entry check can refuse it.
    expect(parseAimResult({ summary: summarise(bad, 1), results: bad }, targets)).toBeNull();
  });

  it.each([null, 5, "x", [], { summary: valid.summary }, { results }, { summary: null, results }, { summary: valid.summary, results: "x" }])(
    "rejects %j",
    (raw) => expect(parseAimResult(raw, targets)).toBeNull(),
  );
});

describe("aimKeyAction", () => {
  it("Space starts the test once, and answers a target only while one is showing", () => {
    expect(aimKeyAction(" ", false, "waiting")).toBe("start");
    expect(aimKeyAction(" ", false, "running")).toBe("space");
    expect(aimKeyAction(" ", false, "busy")).toBeNull();
    expect(aimKeyAction(" ", false, "done")).toBeNull();
  });

  it("a held Space (key repeat) never answers a target", () => {
    expect(aimKeyAction(" ", true, "running")).toBeNull();
    expect(aimKeyAction(" ", true, "waiting")).toBeNull();
  });

  it("R and C only after a run, either case", () => {
    expect(aimKeyAction("r", false, "done")).toBe("again");
    expect(aimKeyAction("R", false, "done")).toBe("again");
    expect(aimKeyAction("c", false, "done")).toBe("recalibrate");
    expect(aimKeyAction("C", false, "done")).toBe("recalibrate");
    for (const phase of ["waiting", "running", "busy"] as const) {
      expect(aimKeyAction("r", false, phase)).toBeNull();
      expect(aimKeyAction("c", false, phase)).toBeNull();
    }
  });

  it("Esc ends it at any point", () => {
    for (const phase of ["waiting", "running", "busy", "done"] as const) expect(aimKeyAction("Escape", false, phase)).toBe("end");
  });

  it("other keys do nothing", () => {
    expect(aimKeyAction("Enter", false, "running")).toBeNull();
    expect(aimKeyAction("a", false, "done")).toBeNull();
  });
});

describe("AimFocus", () => {
  it("the keyboard is unproven until a key reaches the page (Windows may keep another app in front)", () => {
    const f = new AimFocus();
    expect(f.keyboardProven).toBe(false);
    f.key();
    expect(f.keyboardProven).toBe(true);
    f.blur();
    expect(f.keyboardProven).toBe(false);
  });

  it("counts every blur during a run", () => {
    const f = new AimFocus();
    f.key();
    f.startRun();
    f.blur();
    f.key();
    f.blur();
    expect(f.endRun()).toBe(2);
  });

  it("a run that starts without the keyboard (lost between runs, never proven) counts it once", () => {
    const f = new AimFocus();
    f.key();
    f.blur(); // e.g. the tray's "Recalibrate gaze" took the foreground between runs
    f.startRun();
    expect(f.endRun()).toBe(1);
    const never = new AimFocus();
    never.startRun();
    expect(never.endRun()).toBe(1);
  });

  it("blurs outside a run are not counted in the next run once a key has come back", () => {
    const f = new AimFocus();
    f.blur();
    f.key();
    f.startRun();
    expect(f.endRun()).toBe(0);
  });
});
