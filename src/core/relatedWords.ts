import { PAGE_PREFIX, type ChromeProfile, type Entry, type PageSource, type Target } from "./types";

/** Learned word → the hosts whose pages it means ("brightspace" → the school's Brightspace host). */
export type LearnedWords = Record<string, string[]>;

/** A word shorter than this is too ambiguous to stand for a site. */
const MIN_WORD_LENGTH = 3;
/** Words that ask for something without naming it; they never become related words. */
const FILLER_WORDS: ReadonlySet<string> = new Set([
  "the", "and", "then", "open", "launch", "start", "run", "please", "for", "from", "with", "into", "onto",
  "page", "pages", "tab", "tabs", "site", "website", "account", "profile", "chrome", "browser", "window",
]);

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Every word that names a Chrome profile (folder, display name, nickname): "school" says where, not what. */
export function profileWords(profiles: ChromeProfile[]): Set<string> {
  return new Set(profiles.flatMap((p) => [p.dir, p.label, ...(p.aliases ?? [])].flatMap(wordsOf)));
}

/** Words of `item` that the chosen page's title does not explain: the ones that must mean its site. */
export function wordsToLearn(item: string, pageTitle: string, skip: ReadonlySet<string>): string[] {
  const titleWords = wordsOf(pageTitle);
  // "func" or "homepages" is the title's own word, typed short or plural.
  const inTitle = (w: string) => titleWords.some((t) => t.startsWith(w) || w.startsWith(t));
  const out: string[] = [];
  for (const w of wordsOf(item)) {
    if (w.length < MIN_WORD_LENGTH || /^\p{N}+$/u.test(w) || FILLER_WORDS.has(w) || skip.has(w) || inTitle(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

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
 * chose a profile the page was never opened in). Shared with launch, so learning uses the URL that opened.
 */
export function openingSource(sources: PageSource[], profileDir: string | undefined): PageSource | undefined {
  return sources.find((s) => s.profileDir === profileDir) ?? sources[0];
}

/** What a confirmed or corrected pick teaches: only a single page, and only words its title leaves out. */
export function learnFromPick(item: string, targets: Target[], skip: ReadonlySet<string>): { words: string[]; host: string } | null {
  const [target] = targets;
  if (targets.length !== 1 || !target || target.entry.launch.type !== "page") return null;
  const source = openingSource(target.entry.launch.sources, target.profileDir);
  if (!source) return null;
  const words = wordsToLearn(item, target.entry.label.slice(PAGE_PREFIX.length), skip);
  return words.length > 0 ? { words, host: hostOf(source.url) } : null;
}
