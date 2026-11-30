import { describe, expect, it } from "vitest";
import { applyResult, cycle, initialState, markSent, moveFocus, reopened, submit, type PopupState } from "../src/renderer/state";
import type { Resolution } from "../src/core/types";
import { E, makeIndex } from "./fixtures";

const index = makeIndex();
const res = (item: string, status: Resolution["status"], ...entries: (typeof E)[keyof typeof E][]): Resolution => ({
  item,
  status,
  source: "local",
  confidence: status === "green" ? 0.99 : 0.6,
  options: entries.map((e) => index.option([{ entry: e }])),
});

function shown(resolutions: Resolution[]): PopupState {
  const s = markSent(initialState(), "typed");
  return applyResult(s, s.sent, resolutions, false);
}

describe("applyResult", () => {
  it("ignores replies to anything but the latest request", () => {
    const s = markSent(markSent(initialState(), "a"), "ab");
    expect(applyResult(s, 1, [res("a", "green", E.claude)], false)).toBe(s);
    expect(applyResult(s, 2, [res("ab", "green", E.claude)], false).chips).toHaveLength(1);
  });

  it("ignores a reply that was in flight when the popup was closed and reopened", () => {
    let s = markSent(initialState(), "discord"); // request 1 still in flight
    s = reopened(s);
    s = markSent(s, "spotify");
    expect(applyResult(s, 1, [res("discord", "green", E.discord)], false)).toBe(s);
    expect(s.text).toBe("spotify");
    expect(s.chips).toEqual([]);
  });

  it("keeps a chip the user changed when the same item is re-resolved", () => {
    let s = moveFocus(shown([res("cod", "amber", E.claude, E.cod)]), 1);
    s = cycle(s, 1);
    s = markSent(s, "cod, discord");
    s = applyResult(s, s.sent, [res("cod", "amber", E.claude, E.cod), res("discord", "green", E.discord)], false);
    expect(s.chips[0]).toMatchObject({ selected: 1, touched: true });
  });
});

describe("submit", () => {
  it("launches straight away when every chip is green", () => {
    const { action } = submit(shown([res("claude", "green", E.claude), res("rocket league", "green", E.rocket)]));
    expect(action).toEqual({ kind: "launch", request: { targets: [{ entryId: "app:claude" }, { entryId: "epic:Sugar" }], corrections: [] } });
  });

  it("stops once on an unsure chip, then launches and remembers the confirmation", () => {
    const first = submit(shown([res("claude", "green", E.claude), res("cod", "amber", E.cod, E.claude)]));
    expect(first.action).toEqual({ kind: "confirm", focus: 1 });
    const second = submit(first.state);
    expect(second.action).toEqual({
      kind: "launch",
      request: { targets: [{ entryId: "app:claude" }, { entryId: "app:cod" }], corrections: [{ item: "cod", targets: [{ entryId: "app:cod" }] }] },
    });
  });

  it("does not ask again for a chip the user already changed", () => {
    let s = moveFocus(shown([res("cod", "amber", E.claude, E.cod)]), 1);
    s = cycle(s, 1);
    expect(submit(s).action).toEqual({
      kind: "launch",
      request: { targets: [{ entryId: "app:cod" }], corrections: [{ item: "cod", targets: [{ entryId: "app:cod" }] }] },
    });
  });

  it("waits for the reply when Enter comes before the preview", () => {
    const s = markSent(initialState(), "claude");
    const { state, action } = submit(s);
    expect(action).toEqual({ kind: "wait" });
    expect(state.submitPending).toBe(true);
  });

  it("cancels a waiting Enter when the user keeps typing", () => {
    let s = submit(markSent(initialState(), "claude")).state;
    expect(s.submitPending).toBe(true);
    s = markSent(s, "claude, discord");
    expect(s.submitPending).toBe(false);
  });

  it("skips unmatched chips and does nothing when nothing matched", () => {
    expect(submit(shown([res("asdf", "none")])).action).toEqual({ kind: "nothing" });
    expect(submit(shown([])).action).toEqual({ kind: "nothing" });
    expect(submit(shown([res("asdf", "none"), res("claude", "green", E.claude)])).action).toMatchObject({ kind: "launch" });
  });
});

describe("focus and cycling", () => {
  it("wraps focus through the chips and back to the input", () => {
    let s = shown([res("a", "green", E.claude), res("b", "green", E.discord)]);
    s = moveFocus(s, 1);
    expect(s.focus).toBe(0);
    s = moveFocus(moveFocus(s, 1), 1);
    expect(s.focus).toBe(-1);
    expect(moveFocus(s, -1).focus).toBe(1);
  });

  it("cycles the focused chip's options", () => {
    let s = moveFocus(shown([res("cod", "amber", E.claude, E.cod, E.discord)]), 1);
    s = cycle(s, -1);
    expect(s.chips[0]).toMatchObject({ selected: 2, touched: true });
  });
});
