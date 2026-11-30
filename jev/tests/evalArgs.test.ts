import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { caseProfileDirs, parseEvalArgs } from "../src/evalArgs";

describe("parseEvalArgs", () => {
  it("requires --judge, so every run says which judge it measures", () => {
    expect(parseEvalArgs([])).toEqual({ error: expect.stringMatching(/--judge/) });
    expect(parseEvalArgs(["--help"])).toEqual({ error: expect.stringMatching(/usage/i) });
    expect(parseEvalArgs(["--judge", "nope"])).toEqual({ error: expect.stringMatching(/fuzzy or local/) });
  });

  it("logs to a temp folder unless told otherwise, never to the launcher's own logs", () => {
    const args = parseEvalArgs(["--judge", "local"]);
    expect(args).toMatchObject({ judge: "local", logs: path.join(os.tmpdir(), "jev-launcher-eval", "logs") });
    expect(parseEvalArgs(["--judge", "fuzzy", "--logs", "x"])).toMatchObject({ judge: "fuzzy", logs: "x" });
  });

  it("passes the optional files through", () => {
    expect(parseEvalArgs(["--judge", "local", "--model", "m.gguf", "--catalog", "c.json", "--out", "o.json", "--save-catalog", "s.json"])).toMatchObject({
      model: "m.gguf",
      catalog: "c.json",
      out: "o.json",
      saveCatalog: "s.json",
    });
  });
});

describe("caseProfileDirs", () => {
  const profiles = [
    { dir: "Profile 5", label: "school (mvsb.ca)", aliases: ["profile 5", "mvsb.ca", "school"] },
    { dir: "Profile 14", label: "lee", aliases: ["profile 14", "lee"] },
  ];

  it("resolves a nickname or folder on this device, so one case runs on every device", () => {
    expect(caseProfileDirs(["school", null, "Profile 14"], profiles)).toEqual(["Profile 5", null, "Profile 14"]);
    expect(caseProfileDirs(undefined, profiles)).toEqual([]);
  });

  it("is null when a named profile is not on this device, so the case is skipped", () => {
    expect(caseProfileDirs(["work"], profiles)).toBeNull();
  });
});
