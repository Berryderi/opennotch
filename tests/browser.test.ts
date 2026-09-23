import { describe, expect, it } from "vitest";
import { applyProfileRefs, findBrowser, findProfileDir, parseChromeProfiles } from "../src/core/catalog/chrome";
import { defaultConfig } from "../src/core/config";

describe("findBrowser on Linux", () => {
  it("finds Chrome on PATH with its profile store", async () => {
    const exists = (p: string) => ["/usr/bin/google-chrome", "/home/u/.config/google-chrome/Local State"].includes(p);
    expect(await findBrowser("linux", { PATH: "/usr/local/bin:/usr/bin" }, "/home/u", exists)).toEqual({
      name: "Chrome",
      exe: "/usr/bin/google-chrome",
      localState: "/home/u/.config/google-chrome/Local State",
    });
  });

  it("falls back to snap Chromium", async () => {
    const exists = (p: string) => ["/snap/bin/chromium", "/home/u/snap/chromium/common/chromium/Local State"].includes(p);
    expect(await findBrowser("linux", { PATH: "/usr/bin:/snap/bin" }, "/home/u", exists)).toEqual({
      name: "Chromium",
      exe: "/snap/bin/chromium",
      localState: "/home/u/snap/chromium/common/chromium/Local State",
    });
  });

  it("returns null without a browser", async () => {
    expect(await findBrowser("linux", { PATH: "/usr/bin" }, "/home/u", () => false)).toBeNull();
  });
});

describe("profile references", () => {
  const state = JSON.stringify({
    profile: {
      info_cache: {
        "Profile 5": { name: "mvsb.ca", hosted_domain: "mvsb.ca" },
        "Profile 18": { name: "Work", hosted_domain: "mvsb.ca" },
        "Profile 14": { name: "lee", hosted_domain: "NO_HOSTED_DOMAIN" },
      },
    },
  });

  it("accepts nicknames keyed by display name and shows the Workspace domain otherwise", () => {
    const profiles = parseChromeProfiles(state, { "MVSB.CA": ["school"] });
    expect(profiles.map(({ dir, label }) => ({ dir, label }))).toEqual([
      { dir: "Profile 5", label: "school (mvsb.ca)" },
      { dir: "Profile 18", label: "Work (mvsb.ca)" },
      { dir: "Profile 14", label: "lee" },
    ]);
    expect(findProfileDir("school", profiles)).toBe("Profile 5");
    expect(findProfileDir("work", profiles)).toBe("Profile 18");
    expect(findProfileDir("Profile 14", profiles)).toBe("Profile 14");
    expect(findProfileDir("nobody", profiles)).toBeUndefined();
    expect(findProfileDir(undefined, profiles)).toBeUndefined();
  });

  it("offers every profile when no personal profiles are configured, and resolves site defaults by name", () => {
    const profiles = [
      { dir: "Profile 5", label: "school (mvsb.ca)", aliases: ["profile 5", "mvsb.ca", "school"] },
      { dir: "Default", label: "Me", aliases: ["default", "me"] },
    ];
    const config = { ...defaultConfig("win32"), websites: [{ name: "Classroom", url: "https://classroom.google.com", defaultProfile: "school" }] };
    expect(applyProfileRefs(config, profiles)).toEqual({
      websites: [{ name: "Classroom", url: "https://classroom.google.com", defaultProfile: "Profile 5" }],
      personalProfiles: ["Profile 5", "Default"],
    });
  });

  it("keeps configured personal profiles in order and drops ones that don't exist here", () => {
    const profiles = [
      { dir: "Profile 14", label: "lee", aliases: ["profile 14", "lee"] },
      { dir: "Profile 2", label: "mango", aliases: ["profile 2", "mango"] },
    ];
    const config = { ...defaultConfig("win32"), personalProfiles: ["mango", "Profile 99", "Profile 14"] };
    expect(applyProfileRefs(config, profiles).personalProfiles).toEqual(["Profile 2", "Profile 14"]);
  });
});
