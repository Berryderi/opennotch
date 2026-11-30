import { describe, expect, it } from "vitest";
import { HandGuard } from "../src/core/gaze/hand";

const RELEASE = 1500;

describe("HandGuard", () => {
  it("moves regardless on the very first frame", () => {
    const g = new HandGuard(RELEASE);
    expect(g.next({ x: 10, y: 20 }, 0)).toEqual({ kind: "move", to: { x: 10, y: 20 }, expect: null });
    expect(g.pointer()).toBeNull();
  });

  it("then expects the pointer where the helper says it put it", () => {
    const g = new HandGuard(RELEASE);
    const step = g.next({ x: 10, y: 20 }, 0);
    g.onReply(step, { moved: true, at: { x: 10, y: 19 } }, 0);
    expect(g.next({ x: 30, y: 40 }, 33)).toEqual({ kind: "move", to: { x: 30, y: 40 }, expect: { x: 10, y: 19 } });
    expect(g.holding).toBe(false);
    expect(g.pointer()).toEqual({ x: 10, y: 19 });
  });

  it("lets the hand hold the pointer when a move is refused, and only watches while it moves", () => {
    const g = new HandGuard(RELEASE);
    g.onReply(g.next({ x: 10, y: 20 }, 0), { moved: true, at: { x: 10, y: 20 } }, 0);
    g.onReply(g.next({ x: 30, y: 40 }, 100), { moved: false, at: { x: -500, y: 300 } }, 100);
    expect(g.holding).toBe(true);
    expect(g.pointer()).toEqual({ x: -500, y: 300 });
    expect(g.next({ x: 30, y: 40 }, 200)).toEqual({ kind: "watch" });
    // The hand keeps moving: its clock restarts each time.
    g.onReply({ kind: "watch" }, { moved: false, at: { x: -490, y: 300 } }, 1000);
    expect(g.next({ x: 30, y: 40 }, 2400)).toEqual({ kind: "watch" });
  });

  it("takes the pointer back once the mouse has been still for the release time", () => {
    const g = new HandGuard(RELEASE);
    g.onReply(g.next({ x: 10, y: 20 }, 0), { moved: false, at: { x: 5, y: 5 } }, 0);
    g.onReply({ kind: "watch" }, { moved: false, at: { x: 5, y: 5 } }, 1000);
    const step = g.next({ x: 30, y: 40 }, 1500);
    expect(step).toEqual({ kind: "move", to: { x: 30, y: 40 }, expect: { x: 5, y: 5 } });
    g.onReply(step, { moved: true, at: { x: 30, y: 40 } }, 1500);
    expect(g.holding).toBe(false);
    expect(g.pointer()).toEqual({ x: 30, y: 40 });
  });

  it("keeps holding if the hand moves again just as gaze takes it back", () => {
    const g = new HandGuard(RELEASE);
    g.onReply(g.next({ x: 10, y: 20 }, 0), { moved: false, at: { x: 5, y: 5 } }, 0);
    const step = g.next({ x: 30, y: 40 }, 1600);
    g.onReply(step, { moved: false, at: { x: 7, y: 5 } }, 1600);
    expect(g.holding).toBe(true);
    expect(g.next({ x: 30, y: 40 }, 1700)).toEqual({ kind: "watch" });
  });
});
