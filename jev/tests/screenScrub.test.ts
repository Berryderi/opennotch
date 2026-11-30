import { describe, expect, it } from "vitest";
import { scrubError } from "../src/core/screen/scrub";

const PROFILE = "C:\\Users\\casey";

describe("scrubError", () => {
  it("replaces the item's path, its file name and the profile folder, whatever their case", () => {
    const item = "C:\\Users\\Casey\\Desktop\\Riot Client.lnk";
    const out = scrubError(`Failed: C:\\USERS\\CASEY\\Desktop\\Riot Client.lnk; "Riot Client.lnk" in C:\\Users\\Casey\\x`, item, PROFILE);
    expect(out.toLowerCase()).not.toContain("casey");
    expect(out).not.toContain("Riot");
    expect(out).toContain("Failed:");
  });

  it("caps a long error", () => {
    expect(scrubError("x".repeat(10_000), "C:\\a", PROFILE).length).toBeLessThanOrEqual(300);
  });

  it("a multi-MB error (the page's text is untrusted) is capped before scrubbing, so it returns quickly", () => {
    const huge = `${PROFILE}${"x".repeat(2_000)}`.repeat(1_000); // ~2 MB, 1000 matches
    const started = performance.now();
    const out = scrubError(huge, "", PROFILE);
    expect(performance.now() - started).toBeLessThan(200);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out.toLowerCase()).not.toContain("casey");
  });

  it("a path cut in two by the input cap never shows its first part", () => {
    // Long paths shrink to "<item>", so where the cap cuts one lands inside the 300 characters kept.
    const item = `D:\\secret-${"d".repeat(190)}\\x.lnk`;
    for (let pad = 0; pad < 40; pad++) {
      const out = scrubError(`${"y".repeat(pad)}${`${item} `.repeat(20)}`, item, PROFILE);
      expect(out).not.toContain("secret");
      expect(out).not.toContain("D:\\");
    }
  });

  it("matches a path whose case changes its length when lowercased (İ) at the right place", () => {
    const profile = "C:\\Users\\İlker";
    expect(scrubError(`İ at C:\\USERS\\İLKER\\x`, "", profile)).toBe("İ at <profile>\\x");
  });

  it("replaces a 1-letter file name only where it stands alone, not inside other words", () => {
    const item = "C:\\Users\\u\\Desktop\\a";
    expect(scrubError("Failed to open path 'a' (a)", item, "C:\\Users\\u")).toBe("Failed to open path '<item>' (<item>)");
  });
});
