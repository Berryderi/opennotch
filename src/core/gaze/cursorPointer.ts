// The cursor page's live pointer: head angles → features → fit → minus the re-centre offset → One Euro filtered, in
// physical px on the virtual desktop. Main clamps it to the displays and snaps it. Browser-safe.
import { FIT_TERMS, ONE_EURO_BETA, ONE_EURO_D_CUTOFF_HZ, ONE_EURO_MIN_CUTOFF_HZ, type FitTerms } from "./cursorTuning";
import { cursorFeatures } from "./features";
import { OneEuroFilter, type OneEuroParams } from "./oneEuro";
import { NO_FACE_MS } from "./pageLogic";
import { applyOffset, predict, type HeadFit, type Point } from "./pointer";

const ONE_EURO: OneEuroParams = { minCutoffHz: ONE_EURO_MIN_CUTOFF_HZ, beta: ONE_EURO_BETA, dCutoffHz: ONE_EURO_D_CUTOFF_HZ };

export class CursorPointer {
  // An adaptive filter instead of a fixed smoothing weight: steady while the head is nearly still, quick when it moves.
  private readonly filter = new OneEuroFilter(ONE_EURO);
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
      // The face was gone long enough to report it: the pointer restarts at the new point instead of crawling over from the old one.
      if (this.noFaceSent) this.filter.reset();
      this.noFaceSent = false;
      return this.filter.filter(applyOffset(predict(this.fit, cursorFeatures(head, this.terms)), this.offset), now);
    }
    if (this.noFaceSent || now - this.lastFaceAt < NO_FACE_MS) return undefined;
    this.noFaceSent = true;
    return null;
  }
}
