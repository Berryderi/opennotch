// The Claude models the PC agent may use as its cloud brain, and what each costs. Prices are Anthropic's first-party
// API rates from the claude-api skill's model table (cached 2026-11-03): one constant, so a price change is one edit.
// Only the current model of each family is allowed (Mythos needs a verified organization, so it is left out).

/** Dollars per million tokens. cacheRead is the read price; a 5-minute cache write is 1.25x the input price. */
interface Price {
  input: number;
  output: number;
  cacheRead: number;
}

interface CloudModel extends Price {
  /** Haiku 5.5 has a second rate card for prompts over 100K tokens. */
  long?: { overTokens: number } & Price;
}

export const CLOUD_PRICES_DATE = "2026-11-03";

export const CLOUD_MODELS = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, long: { overTokens: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 } },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
} as const satisfies Record<string, CloudModel>;

export type CloudModelId = keyof typeof CLOUD_MODELS;

/** Fast and cheap for a voice request: one short tool call a turn. */
export const DEFAULT_CLOUD_MODEL: CloudModelId = "claude-haiku-5-5";

const CACHE_WRITE_FACTOR = 1.25;
const PER_MILLION = 1_000_000;

export function isCloudModel(id: unknown): id is CloudModelId {
  return typeof id === "string" && Object.hasOwn(CLOUD_MODELS, id);
}

/** The usage numbers of one response, as the Messages API reports them. */
export interface CloudUsage {
  input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  output_tokens?: number | null;
}

const count = (n: number | null | undefined): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);

/** What one response cost in dollars. */
export function costUsd(model: CloudModelId, usage: CloudUsage): number {
  const input = count(usage.input_tokens);
  const write = count(usage.cache_creation_input_tokens);
  const read = count(usage.cache_read_input_tokens);
  const output = count(usage.output_tokens);
  const base: CloudModel = CLOUD_MODELS[model];
  const price: Price = base.long && input + write + read > base.long.overTokens ? base.long : base;
  return (input * price.input + write * price.input * CACHE_WRITE_FACTOR + read * price.cacheRead + output * price.output) / PER_MILLION;
}
