// What a spoken "open X" launches, given the launcher matcher's answer. Pure, so the rule is tested apart from Electron.
import { mayList } from "../catalog/chromePages";
import type { Resolution, Target } from "../types";
import { MAX_OPEN_CHOICES } from "./executor";

export type OpenDecision =
  | { kind: "none" }
  /** `choices`: catalog labels to read out; empty when the request cannot be answered with one pick. */
  | { kind: "unsure"; choices: string[] }
  /** `taught`: a pick to remember for the words that were said, so they open it straight away next time. */
  | { kind: "launch"; targets: Target[]; taught: { item: string; targets: Target[] } | null };

/**
 * Sure items launch their first reading. One unsure item offers its readings as numbered choices; a pick (the index of
 * a choice) launches that reading and is remembered. A pick that does not fit what the matcher answers now launches
 * nothing: the user's number is never applied to a different list.
 */
export function decideOpen(resolutions: Resolution[], pick?: number): OpenDecision {
  if (resolutions.length === 0 || resolutions.every((r) => r.status === "none")) return { kind: "none" };
  // What a card may list, for reading it out and for counting a pick along it.
  const listed = (r: Resolution) => r.options.filter((o) => o.targets.every((t) => mayList(t.entry, r.item)));
  if (pick !== undefined) {
    const only = resolutions.length === 1 ? resolutions[0]! : null;
    const chosen = only && only.status !== "none" && Number.isInteger(pick) && pick >= 0 && pick < MAX_OPEN_CHOICES ? listed(only)[pick] : undefined;
    if (!only || !chosen) return { kind: "unsure", choices: [] };
    return { kind: "launch", targets: chosen.targets, taught: { item: only.item, targets: chosen.targets } };
  }
  if (resolutions.some((r) => r.status !== "green")) {
    const only = resolutions.length === 1 ? resolutions[0]! : null;
    const choices = only && only.status === "amber" ? listed(only).slice(0, MAX_OPEN_CHOICES).map((o) => o.label) : [];
    // Every reading was held back: "not found", never an empty card.
    if (only?.status === "amber" && only.options.length > 0 && choices.length === 0) return { kind: "none" };
    return { kind: "unsure", choices };
  }
  return { kind: "launch", targets: resolutions.flatMap((r) => r.options[0]?.targets ?? []), taught: null };
}
