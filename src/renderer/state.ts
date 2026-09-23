import { toWire } from "../core/catalogIndex";
import type { LaunchRequest, Resolution } from "../core/types";

export interface Chip {
  resolution: Resolution;
  selected: number;
  /** The user picked this option themselves. */
  touched: boolean;
}

export interface PopupState {
  text: string;
  /** Id of the latest resolve request sent. */
  sent: number;
  /** Id of the reply currently on screen. */
  shown: number;
  chips: Chip[];
  /** Index of the highlighted chip; -1 = the text box. */
  focus: number;
  /** Enter was pressed once with unsure chips on screen. */
  armed: boolean;
  submitPending: boolean;
  offline: boolean;
}

export type SubmitAction =
  | { kind: "nothing" }
  | { kind: "wait" }
  | { kind: "confirm"; focus: number }
  | { kind: "launch"; request: LaunchRequest };

export const initialState = (): PopupState => ({
  text: "", sent: 0, shown: 0, chips: [], focus: -1, armed: false, submitPending: false, offline: false,
});

/** New text supersedes any Enter that was waiting for the previous text's reply. */
export function markSent(s: PopupState, text: string): PopupState {
  return { ...s, text, sent: s.sent + 1, armed: false, submitPending: false };
}

/** Fresh popup, but request ids keep counting so a reply from before it closed cannot match. */
export function reopened(s: PopupState): PopupState {
  return { ...initialState(), sent: s.sent, shown: s.sent };
}

export function applyResult(s: PopupState, id: number, resolutions: Resolution[], offline: boolean): PopupState {
  if (id !== s.sent) return s;
  const chips = resolutions.map((resolution): Chip => {
    const previous = s.chips.find((c) => c.touched && c.resolution.item === resolution.item);
    const keep = previous ? resolution.options.findIndex((o) => o.label === previous.resolution.options[previous.selected]?.label) : -1;
    return keep >= 0 ? { resolution, selected: keep, touched: true } : { resolution, selected: 0, touched: false };
  });
  return { ...s, shown: id, chips, focus: Math.min(s.focus, chips.length - 1), offline };
}

export function moveFocus(s: PopupState, dir: 1 | -1): PopupState {
  const slots = s.chips.length + 1; // chips plus the text box
  const focus = ((s.focus + 1 + dir + slots) % slots) - 1;
  return { ...s, focus };
}

export function cycle(s: PopupState, dir: 1 | -1): PopupState {
  const chip = s.chips[s.focus];
  if (!chip || chip.resolution.options.length < 2) return s;
  const n = chip.resolution.options.length;
  const chips = s.chips.map((c, i) => (i === s.focus ? { ...c, selected: (c.selected + dir + n) % n, touched: true } : c));
  return { ...s, chips, armed: false };
}

export function submit(s: PopupState): { state: PopupState; action: SubmitAction } {
  if (s.sent > s.shown) return { state: { ...s, submitPending: true }, action: { kind: "wait" } };
  const live = s.chips.filter((c) => c.resolution.status !== "none" && c.resolution.options.length > 0);
  if (live.length === 0) return { state: { ...s, submitPending: false }, action: { kind: "nothing" } };
  const unsure = s.chips.findIndex((c) => c.resolution.status === "amber" && !c.touched);
  if (unsure >= 0 && !s.armed) {
    return { state: { ...s, armed: true, focus: unsure, submitPending: false }, action: { kind: "confirm", focus: unsure } };
  }
  const pick = (c: Chip) => c.resolution.options[c.selected]!;
  const request: LaunchRequest = {
    targets: live.flatMap((c) => pick(c).targets.map(toWire)),
    // Confirmed guesses and manual picks are remembered, so next time they are instant.
    corrections: live
      .filter((c) => c.touched || c.resolution.status === "amber")
      .map((c) => ({ item: c.resolution.item, targets: pick(c).targets.map(toWire) })),
  };
  return { state: { ...s, armed: false, submitPending: false }, action: { kind: "launch", request } };
}
