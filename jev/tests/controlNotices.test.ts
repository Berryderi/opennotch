import { describe, expect, it } from "vitest";
import { MAX_NOTICES, NOTICE_MAX_AGE_MS, Notices } from "../src/control/notices";

describe("due reminders kept for the phone", () => {
  it("keeps the last ten, each with a time that only goes up, for at most twelve hours", () => {
    let now = 1_000;
    const n = new Notices(() => now);
    for (let i = 0; i < MAX_NOTICES + 2; i++) n.add(`r${i}`);
    expect(n.list().map((x) => x.text)).toEqual(Array.from({ length: MAX_NOTICES }, (_, i) => `r${i + 2}`));
    const at = n.list().map((x) => x.at);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(new Set(at).size).toBe(MAX_NOTICES);
    now += NOTICE_MAX_AGE_MS + MAX_NOTICES + 2;
    expect(n.list()).toEqual([]);
  });
});
