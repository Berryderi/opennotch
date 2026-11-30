import { describe, expect, it } from "vitest";
import { CLOUD_MODELS, CLOUD_PRICES_DATE, costUsd, DEFAULT_CLOUD_MODEL, isCloudModel } from "../src/core/agent/claudeModels";

describe("cloud models and prices", () => {
  it("defaults to Claude Haiku 5.5 and allows only the current models", () => {
    expect(DEFAULT_CLOUD_MODEL).toBe("claude-haiku-5-5");
    expect(Object.keys(CLOUD_MODELS).sort()).toEqual(["claude-fable-5-2", "claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"]);
    expect(isCloudModel("claude-haiku-5-5")).toBe(true);
    expect(isCloudModel("claude-haiku-4-5")).toBe(false);
    expect(isCloudModel("claude-haiku-5-5-20260101")).toBe(false);
    expect(isCloudModel("toString")).toBe(false);
    expect(CLOUD_PRICES_DATE).toBe("2026-11-03");
  });

  it("prices input, cache writes, cache reads and output separately", () => {
    // Haiku 5.5: $0.10 in, $0.50 out per million; cache write 1.25x, read 0.1x the input rate.
    const usd = costUsd("claude-haiku-5-5", { input_tokens: 10_000, cache_creation_input_tokens: 10_000, cache_read_input_tokens: 10_000, output_tokens: 10_000 });
    expect(usd).toBeCloseTo((0.1 + 0.125 + 0.01 + 0.5) / 100, 12);
  });

  it("uses Haiku's long-prompt rate card above 100K prompt tokens", () => {
    const usd = costUsd("claude-haiku-5-5", { input_tokens: 100_001, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 });
    expect(usd).toBeCloseTo((100_001 * 0.5) / 1e6, 10);
  });

  it("treats missing or odd usage numbers as zero", () => {
    expect(costUsd("claude-opus-5-5", { input_tokens: 1_000_000, output_tokens: Number.NaN, cache_read_input_tokens: null })).toBeCloseTo(4, 10);
  });
});
