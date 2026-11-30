// Every tunable number for gaze cursor mode, in one place. Start values come from the spec
// (docs/superpowers/specs/2026-09-29-gaze-cursor-design.md); Phase 0 measured or confirmed each tagged one
// (docs/superpowers/specs/2026-09-29-gaze-cursor-TODO.md). Browser-safe: no node or electron imports.

/** Snap to a clickable whose rectangle is this close to the gaze point (physical px): one desktop-icon spacing. [[SNAP_RADIUS_PX]] */
export const SNAP_RADIUS_PX = 76;
/** Another item must be this much closer (a fraction of the current one's distance) to take the snap over. [[SNAP_HYSTERESIS]] */
export const SNAP_HYSTERESIS = 0.2;
/** Most "clickables near p" lookups per second. [[UIA_RATE_HZ]] */
export const UIA_RATE_HZ = 10;
/** A lookup is repeated only once the gaze point has moved this far from the last one (physical px). */
export const NEAR_MOVE_PX = 8;
/** A still head repeats the lookup after this long anyway, so a changed screen (a dialog, a scroll) is noticed. */
export const LOOKUP_REFRESH_MS = 800;
/** The gaze point must be this far outside the snapped item before another may take the snap (physical px): head wobble must not flip it. */
export const SNAP_HOLD_PX = 14;
/** Another item must stay the choice this long before the snap moves to it (ms): one noisy frame must not move the pointer. */
export const SNAP_DWELL_MS = 200;
/** The physical mouse must be still this long before gaze takes the pointer back. [[HAND_RELEASE_MS]] */
export const HAND_RELEASE_MS = 1500;
/** How long the "clicking…" cue shows before a click happens. [[CLICK_CUE_MS]] */
export const CLICK_CUE_MS = 500;
/** With nothing snapped, the cue sits on a square this wide around the pointer (physical px). */
export const CUE_BOX_PX = 48;
/** The pointer may stray this far off the cue's anchor before the click is cancelled (physical px). */
export const CUE_MARGIN_PX = 8;
/** Wheel notches for "scroll down" / "scroll up": shared with the click/move engine, so it lives in core/screen/commands. */
export { SCROLL_NOTCHES } from "../screen/commands";
/**
 * While a cue shows, the pointer is held on its anchor and the click is cancelled only when the gaze point is farther
 * than this from the anchor's rectangle (physical px): a deliberate move away, not the wobble of speaking. (A moved mouse
 * still cancels at CUE_MARGIN_PX.) [[CUE_ESCAPE_PX]]
 */
export const CUE_ESCAPE_PX = 160;
/** A spoken command acts where the pointer was this long before the phrase began (ms): the head moves as you start to speak. [[PRE_SPEECH_MS]] */
export const PRE_SPEECH_MS = 150;
/** How much pointer history is kept for that look-back (ms). */
export const POINTER_HISTORY_MS = 3000;

/**
 * The One Euro filter on the head pointer (see oneEuro.ts), tuned with the simulation's head-noise model (white 28 px +
 * wander 9 px at 30 fps, tests/gazeOneEuro.test.ts): resting jitter a quarter of the old 0.3 smoothing's, and an 800 px
 * head move 90 % done within 400 ms. [[ONE_EURO]]
 */
export const ONE_EURO_MIN_CUTOFF_HZ = 0.01;
export const ONE_EURO_BETA = 0.0002;
export const ONE_EURO_D_CUTOFF_HZ = 0.55;

/** Head features the fit uses: "linear" is [m8, m9]; "quadratic" adds m8², m9² and m8·m9 for wide head turns. */
export type FitTerms = "linear" | "quadratic";
/** [[FIT_TERMS]] */
export const FIT_TERMS: FitTerms = "linear";
/** Calibration dots on each display other than the primary, as fractions of it (fx, fy): four corners and the centre. [[CAL_DOTS_SECONDARY]] */
export const SECONDARY_CAL: readonly (readonly [number, number])[] = [
  [0.5, 0.5],
  [0.15, 0.15],
  [0.85, 0.15],
  [0.15, 0.85],
  [0.85, 0.85],
];

/** A request to the pointer helper that takes longer than this has failed. */
export const HELPER_TIMEOUT_MS = 2000;
/** The helper compiles its C# when it starts (the icon reader's cold start measured ~1.5 s): room for a slow PC. */
export const HELPER_START_TIMEOUT_MS = 15_000;
