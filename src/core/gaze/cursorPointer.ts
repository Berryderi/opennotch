// The cursor page's live pointer: head angles → features → fit → minus the re-centre offset → smoothed, in
// physical px on the virtual desktop. Main clamps it to the displays and snaps it. Browser-safe.
import { FIT_TERMS, type FitTerms } from "./cursorTuning";
import { cursorFeatures } from "./features";
import { NO_FACE_MS } from "./pageLogic";
import { applyOffset, predict, smooth, SMOOTH, type HeadFit, type Point } from "./pointer";

export class CursorPointer {
  private smoothed: Point | null = null;
  private lastFaceAt: number;
  private noFaceSent = false;

  constructor(
    private readonly fit: HeadFit,
    private readonly offset: Point,
    start: number,
    private readonly terms: FitTerms = FIT_TERMS,
  ) {
    this.lastFaceAt = start;
  }

  /**
   * What to send for this frame: the point (a face was seen), null (no face for NO_FACE_MS; sent once), or
   * undefined (nothing new: a short face loss, such as a blink or a turn, keeps the pointer where it is).
   */
  frame(now: number, head: readonly [number, number] | null): Point | null | undefined {
    if (head) {
      this.lastFaceAt = now;
      this.noFaceSent = false;
      this.smoothed = smooth(this.smoothed, applyOffset(predict(this.fit, cursorFeatures(head, this.terms)), this.offset), SMOOTH);
      return this.smoothed;
    }
    if (this.noFaceSent || now - this.lastFaceAt < NO_FACE_MS) return undefined;
    this.noFaceSent = true;
    return null;
  }
}
