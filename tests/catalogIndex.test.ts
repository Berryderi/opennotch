import { describe, expect, it } from "vitest";
import { toWire, uniqueByLabel } from "../src/core/catalogIndex";
import { E, makeIndex } from "./fixtures";

describe("CatalogIndex", () => {
  const index = makeIndex();

  it("finds entries by id or case-insensitive label", () => {
    expect(index.find("app:claude")).toBe(E.claude);
    expect(index.find("rocket league")).toBe(E.rocket);
    expect(index.find("nope")).toBeUndefined();
  });

  it("describes options, including the profile for websites and presets", () => {
    expect(index.option([{ entry: E.gmail, profileDir: "Profile 5" }]).label).toBe("Website: Gmail · school (mvsb.ca)");
    expect(index.option([{ entry: E.rocket }, { entry: E.discord }]).label).toBe("Rocket League + Discord");
  });

  it("maps profile labels to directories", () => {
    expect(index.profileByLabel("school (mvsb.ca)")?.dir).toBe("Profile 5");
  });

  it("rebuilds targets from the wire and drops unknown entries or profiles", () => {
    expect(index.fromWire([{ entryId: "web:gmail", profileDir: "Profile 5" }, { entryId: "app:gone" }, { entryId: "app:claude", profileDir: "Profile 99" }])).toEqual([
      { entry: E.gmail, profileDir: "Profile 5" },
    ]);
    expect(toWire({ entry: E.gmail, profileDir: "Profile 5" })).toEqual({ entryId: "web:gmail", profileDir: "Profile 5" });
    expect(toWire({ entry: E.claude })).toEqual({ entryId: "app:claude" });
  });
});

describe("uniqueByLabel", () => {
  it("keeps the first entry per label and drops Jev's reserved labels", () => {
    const none = { ...E.claude, id: "app:none", label: "None" };
    const dupe = { ...E.claude, id: "app:claude-2" };
    expect(uniqueByLabel([E.claude, dupe, none, E.discord])).toEqual([E.claude, E.discord]);
  });
});
