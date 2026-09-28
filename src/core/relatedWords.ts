import { KIND_PREFIX } from "./fuzzy";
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

/**
 * Every word that names an app, game, website, folder or Chrome profile: "docs" already means Google Docs,
 * so it cannot mean the site of the page picked (seen: "docs on school account" taught docs → a Google
 * Account page).
 */
export function namingWords(entries: Entry[]): Set<string> {
  return new Set(entries.filter((e) => e.launch.type !== "page").flatMap((e) => wordsOf(e.label.replace(KIND_PREFIX, ""))));
}

/** Levenshtein distance of at most one: a letter left out, added or changed ("acount" → "account"). */
function oneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return a.length - i - j <= 1 && b.length - i - j <= 1;
}

/** Only words this long are compared letter by letter; shorter ones differ by one letter too easily. */
const MIN_TYPO_LENGTH = 5;

/** `w` is the skip word `s` itself, typed short ("doc"), plural ("gmails"), or with one typo ("acount"). */
function sameWord(w: string, s: string): boolean {
  if (w === s || s.startsWith(w) || w === `${s}s` || w === `${s}es`) return true;
  return w.length >= MIN_TYPO_LENGTH && s.length >= MIN_TYPO_LENGTH && oneEdit(w, s);
}

/** Words of `item` that the chosen page's title does not explain: the ones that must mean its site. */
export function wordsToLearn(item: string, pageTitle: string, skip: ReadonlySet<string>): string[] {
  const titleWords = wordsOf(pageTitle);
  // "func" or "homepages" is the title's own word, typed short or plural.
  const inTitle = (w: string) => titleWords.some((t) => t.startsWith(w) || w.startsWith(t));
  const skipped = (w: string) => FILLER_WORDS.has(w) || [...FILLER_WORDS, ...skip].some((s) => sameWord(w, s));
  const out: string[] = [];
  for (const w of wordsOf(item)) {
    if (w.length < MIN_WORD_LENGTH || /^\p{N}+$/u.test(w) || skipped(w) || inTitle(w) || out.includes(w)) continue;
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
