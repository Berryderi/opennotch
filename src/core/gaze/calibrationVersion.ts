// Browser-safe on purpose: the overlay page stamps this on the calibration it sends, and calibration.ts
// (which uses node:fs) checks it; both import it from here so they cannot disagree.

/** Bumped whenever the saved shape changes; a mismatch is treated as invalid rather than guessed at. */
export const CALIBRATION_VERSION = 1;
