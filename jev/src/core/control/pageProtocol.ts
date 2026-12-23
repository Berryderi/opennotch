// The limits and tones of what voice control says. It used to be drawn on the PC; now it only goes to the phone.

/** A reply is a short sentence (it can quote what was heard); anything longer is cut by the sender. */
export const MAX_PILL_CHARS = 200;
/** The PC agent's answer, or the exact thing it asks to confirm, may run to about three lines. */
export const MAX_LONG_PILL_CHARS = 300;

export type PillTone = "idle" | "info" | "doing" | "ok" | "warn";
