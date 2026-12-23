import type { Entry, PageSource } from "./types";

/** Learned word → the hosts whose pages it means ("brightspace" → the school's Brightspace host). */
export type LearnedWords = Record<string, string[]>;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Learned words that appear in `item` as whole words, with their hosts. */
export function learnedIn(item: string, learned: LearnedWords): { word: string; hosts: string[] }[] {
  const words = new Set(wordsOf(item));
  return Object.entries(learned)
    .filter(([word, hosts]) => words.has(word) && hosts.length > 0)
    .map(([word, hosts]) => ({ word, hosts }));
}

export const hostOf = (url: string): string => new URL(url).host;

/** Page entries found on one of `hosts`. */
export function onSites(entries: Entry[], hosts: string[]): Entry[] {
  return entries.filter((e) => e.launch.type === "page" && e.launch.sources.some((s) => hosts.includes(hostOf(s.url))));
}

/**
 * The source a page opens from in `profileDir`: its own visit there, else the best-used one (the user
 * chose a profile the page was never opened in).
 */
export function openingSource(sources: PageSource[], profileDir: string | undefined): PageSource | undefined {
  return sources.find((s) => s.profileDir === profileDir) ?? sources[0];
}
