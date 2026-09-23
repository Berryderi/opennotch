import type { RankedLabel } from "./jev";
import { normalise } from "./text";

const EXACT = 1;
const PREFIX_OR_WORD = 0.85;
const SUBSTRING = 0.7;
const LABEL_PREFIX = /^(?:website|folder):\s*|^chrome\s*[–-]\s*/i;

function bigrams(s: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}

/** Sørensen–Dice coefficient over character bigrams. */
export function dice(a: string, b: string): number {
  if (a === b) return 1;
  const left = bigrams(a);
  const right = bigrams(b);
  if (left.length === 0 || right.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const g of left) counts.set(g, (counts.get(g) ?? 0) + 1);
  let hits = 0;
  for (const g of right) {
    const c = counts.get(g) ?? 0;
    if (c > 0) {
      hits++;
      counts.set(g, c - 1);
    }
  }
  return (2 * hits) / (left.length + right.length);
}

function scoreAgainst(q: string, label: string): number {
  if (label === q) return EXACT;
  if (label.startsWith(q) || label.split(/\s+/).includes(q)) return PREFIX_OR_WORD;
  if (label.includes(q)) return SUBSTRING;
  return dice(q, label);
}

export function fuzzyScore(query: string, label: string): number {
  const q = normalise(query);
  if (!q) return 0;
  const full = label.toLowerCase();
  return Math.max(scoreAgainst(q, full), scoreAgainst(q, full.replace(LABEL_PREFIX, "").trim()));
}

export function fuzzyRank(query: string, labels: string[]): RankedLabel[] {
  return labels.map((label) => ({ label, p: fuzzyScore(query, label) })).sort((a, b) => b.p - a.p);
}
