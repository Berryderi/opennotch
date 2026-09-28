import type { RankedLabel } from "./judge";
import { normalise } from "./text";

const EXACT = 1;
const PREFIX_OR_WORD = 0.85;
const SUBSTRING = 0.7;
/** Fewest words a name needs before its initials count as a word match ("cod" → Call of Duty); two-word initials score lower. */
const MIN_INITIALS_WORDS = 3;
/** Short queries that may be abbreviations ("rl", "dc", "ppt"); longer ones are words. */
const ABBREVIATION = /^[a-z]{2,5}$/;
/** "rl" → Rocket League: the initials of a two-word name, just below a prefix match. */
const TWO_WORD_INITIALS = 0.8;
/** Other abbreviations score from here, up by how much of the name the letters cover. */
const ABBREVIATION_BASE = 0.6;
const ABBREVIATION_COVERAGE = 0.2;
/** Abbreviations skip vowels inside words; one that leans on them is probably not meant. */
const VOWEL_PENALTY = 0.1;
const VOWEL = /[aeiou]/;
/** The kind a label starts with ("Website: ", "Page: ", "Chrome – "); names are matched without it. */
export const KIND_PREFIX = /^(?:website|folder|page):\s*|^chrome\s*[–-]\s*/i;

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

/** "call of duty" → "cod". */
function initials(label: string): string {
  const words = label.split(/[\s:–-]+/).filter(Boolean);
  return words.length >= MIN_INITIALS_WORDS ? words.map((w) => w[0]).join("") : "";
}

function scoreAgainst(q: string, label: string): number {
  if (label === q) return EXACT;
  if (label.startsWith(q) || label.split(/\s+/).includes(q) || initials(label) === q) return PREFIX_OR_WORD;
  if (label.includes(q)) return SUBSTRING;
  return dice(q, label);
}

/**
 * "dc" → Discord, "ppt" → PowerPoint: the query's letters in order, starting at the name's first
 * letter, preferring word starts (camel case included). Scores below a prefix match; 0 when not one.
 */
export function abbreviationScore(q: string, name: string): number {
  if (!ABBREVIATION.test(q)) return 0;
  const words = name.split(/[\s:–-]+/).filter(Boolean);
  if (words.length === 2 && words.map((w) => w[0]!.toLowerCase()).join("") === q) return TWO_WORD_INITIALS;
  const letters: string[] = [];
  const starts: boolean[] = [];
  [...name].forEach((c, i) => {
    if (!/[a-z0-9]/i.test(c)) return;
    const prev = name[i - 1] ?? "";
    starts.push(letters.length === 0 || !/[a-z0-9]/i.test(prev) || (/[a-z]/.test(prev) && /[A-Z]/.test(c)));
    letters.push(c.toLowerCase());
  });
  if (letters[0] !== q[0]) return 0;
  let at = 1;
  let penalty = 0;
  for (const ch of q.slice(1)) {
    let j = letters.findIndex((l, k) => k >= at && l === ch && starts[k]);
    if (j < 0) j = letters.indexOf(ch, at);
    if (j < 0) return 0;
    if (VOWEL.test(ch) && !starts[j]) penalty = VOWEL_PENALTY;
    at = j + 1;
  }
  return ABBREVIATION_BASE + (ABBREVIATION_COVERAGE * q.length) / letters.length - penalty;
}

/** `abbreviations` false: only a word, prefix or close spelling counts ("dc" no longer finds Discord). */
export function fuzzyScore(query: string, label: string, abbreviations = true): number {
  const q = normalise(query);
  if (!q) return 0;
  const full = label.toLowerCase();
  const name = label.replace(KIND_PREFIX, "").trim();
  return Math.max(scoreAgainst(q, full), scoreAgainst(q, name.toLowerCase()), abbreviations ? abbreviationScore(q, name) : 0);
}

export function fuzzyRank(query: string, labels: string[]): RankedLabel[] {
  return labels.map((label) => ({ label, p: fuzzyScore(query, label) })).sort((a, b) => b.p - a.p);
}
