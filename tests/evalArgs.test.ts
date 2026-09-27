import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseEvalArgs } from "../src/evalArgs";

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
