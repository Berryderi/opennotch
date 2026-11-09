// The physical mouse always wins: gaze stops moving the pointer as soon as the hand has moved it, and takes it
// back only once the mouse has been still for the release time. Pure: the controller sends the pointer helper
// what `next` says and passes the helper's reply to `onReply`. Browser-safe.
import type { Point } from "./pointer";

/** What to ask the helper for this frame. */
export type HandStep =
  /** Put the pointer at `to`, but only if it is still at `expect` (null: regardless). */
  | { kind: "move"; to: Point; expect: Point | null }
  /** The hand holds the pointer: only ask where it is. */
  | { kind: "watch" };

/** The helper's answer to either step: whether it moved the pointer, and where the pointer is now. */
export interface PointerReply {
  moved: boolean;
  at: Point;
}

const samePoint = (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y;

export class HandGuard {
  /** Where gaze last put the pointer; null before the first move. */
  private lastSet: Point | null = null;
  /** While the hand holds the pointer: where it was last seen, and since when it has been there. */
  private hand: { at: Point; since: number } | null = null;

  constructor(private readonly releaseMs: number) {}

  get holding(): boolean {
    return this.hand !== null;
  }

  /** Where the pointer is as far as the last reply said: the hand's position while it holds, else gaze's. */
  pointer(): Point | null {
    return this.hand?.at ?? this.lastSet;
  }

  next(to: Point, now: number): HandStep {
    if (!this.hand) return { kind: "move", to, expect: this.lastSet };
    if (now - this.hand.since < this.releaseMs) return { kind: "watch" };
    // Still long enough: gaze takes it back, unless the hand moves it again before this move lands.
    return { kind: "move", to, expect: this.hand.at };
  }

  onReply(step: HandStep, reply: PointerReply, now: number): void {
    if (step.kind === "move" && reply.moved) {
      this.lastSet = reply.at;
      this.hand = null;
      return;
    }
    // A refused move or a watch: the hand has the pointer. Its clock restarts whenever the pointer has moved.
    if (!this.hand || !samePoint(this.hand.at, reply.at)) this.hand = { at: reply.at, since: now };
  }
}
