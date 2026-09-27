import path from "node:path";
import { describe, expect, it } from "vitest";
import { MATCH_MODEL, matchModelDir, matchModelFile } from "../src/core/matchModel";

describe("MATCH_MODEL", () => {
  it("pins one file by commit, size and hash", () => {
    expect(MATCH_MODEL.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(MATCH_MODEL.files).toHaveLength(1);
    expect(MATCH_MODEL.files[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(MATCH_MODEL.files[0]!.name).toMatch(/\.gguf$/);
  });

  it("lives in its own folder under the app's data", () => {
    expect(matchModelDir("data")).toBe(path.join("data", "match", MATCH_MODEL.id));
    expect(matchModelFile("data")).toBe(path.join("data", "match", MATCH_MODEL.id, MATCH_MODEL.files[0]!.name));
  });
});
