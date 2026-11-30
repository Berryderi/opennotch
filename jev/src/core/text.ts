const SEPARATORS = /,|&|\+|\band\b|\bthen\b/i;
const LEADING_FILLER = /^(?:(?:please|open|launch|start|run|up|my|the)\s+)+/;

/** Splits "a, b and c" into ["a", "b", "c"]. */
export function splitItems(input: string): string[] {
  return input
    .split(SEPARATORS)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** The key used for remembered corrections and aliases. */
export function normalise(item: string): string {
  return item.toLowerCase().replace(/\s+/g, " ").trim().replace(LEADING_FILLER, "").trim();
}
