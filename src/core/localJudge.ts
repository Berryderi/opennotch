import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fuzzyScore, KIND_PREFIX } from "./fuzzy";
import type { Choice, ItemJudgement, Judge, JudgeItem, JudgeResult } from "./judge";
import { nullLogger, type Logger } from "./log";
import { normalise } from "./text";

/** Turns texts into vectors whose dot product says how alike their meanings are. */
export interface Embedder {
  embed(texts: string[]): Promise<Float32Array[]>;
}

/** Share of a score that comes from meaning; the rest is spelling (fuzzy). Set in the 2026-09-26 eval. */
export const MEANING_WEIGHT = 0.5;
/** An item counts as matched when its best entry is spelled this alike (a word, prefix or abbreviation)… */
export const MIN_SPELLING = 0.6;
/**
 * …or means this much the same (cosine). Set 2026-09-26 between the highest meaning 50 random letter
 * strings reach (0.742, `eval/nonsense.json`) and the lowest meaning-only right pick in the eval's tune
 * half (0.808): below both, "asdfqwerty" finds nothing.
 */
export const MIN_MEANING = 0.775;
/**
 * The most a match found by leaving one word out can be sure of: always asked first, since the word left
 * out may matter. ("english brightspace" → the English course; confirming it teaches "brightspace".)
 */
export const WITHOUT_WORD_CONFIDENCE = 0.5;
/** Words shorter than this are never the one left out. */
const MIN_LEFT_OUT = 3;
/** Fewest letters what is left must have: "ghs" is inside too many names ("highschool"). */
const MIN_REST = 4;
/** How many ranked entries a judgement carries; the resolver shows five. */
export const MAX_RANKED = 20;
export const LOCAL_MODEL_NAME = "local";

const PAGE_PREFIX = /^page:\s*/i;
/** After a failed warm-up (offline, no model), how long before a request may start another. */
export const WARM_RETRY_MS = 60_000;
/** Page names that mean "the start of this section", in any site. */
const LANDING_PAGE = /^(?:home|homepage|home page|main page|start page|dashboard|overview)$/i;
const SECTION_SEPARATOR = " - ";

/** What an entry is, in words: its name without the kind prefix, what kind it is, and its description. */
export function choiceText(c: Choice): string {
  const kind = /^website:/i.test(c.label) ? "website" : /^folder:/i.test(c.label) ? "folder" : /^chrome\s*[–-]/i.test(c.label) ? "chrome profile" : "";
  return [c.label.replace(KIND_PREFIX, "").trim(), kind, c.description ?? ""].filter(Boolean).join(" · ");
}

/** The words a profile answers to: "school (mvsb.ca)" → "school", "mvsb.ca". */
function profileWords(label: string): string[] {
  const lower = label.toLowerCase();
  const inBrackets = [...lower.matchAll(/[([]([^)\]]+)[)\]]/g)].map((m) => m[1]!.trim());
  return [lower.replace(/\s*[([].*$/, "").trim(), ...inBrackets].filter(Boolean);
}

/** The profile an item names, by its longest nickname said as whole words. */
export function namedProfile(item: string, profileLabels: string[]): { label: string; phrase: string } | null {
  const text = ` ${item.toLowerCase()} `;
  let best: { label: string; phrase: string } | null = null;
  for (const label of profileLabels) {
    for (const phrase of profileWords(label)) {
      if (text.includes(` ${phrase} `) && (!best || phrase.length > best.phrase.length)) best = { label, phrase };
    }
  }
  return best;
}

/** The item without its profile words: "gmail on my school account" → "gmail". */
export function withoutProfile(item: string, phrase: string): string {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const spoken = new RegExp(`\\b(?:(?:on|in|with|using|from)\\s+)?(?:(?:my|the)\\s+)?${escaped}(?:\\s+(?:account|profile|chrome))?\\b`);
  return item.toLowerCase().replace(spoken, " ").replace(/\s+/g, " ").trim();
}

/** "Page: Homepage - COURSE-CHARLIE-English-Harper" → the page, and the section (course, folder…) it belongs to. */
export function sectionOf(label: string): { page: string; section: string } | null {
  if (!PAGE_PREFIX.test(label)) return null;
  const title = label.replace(PAGE_PREFIX, "");
  const at = title.indexOf(SECTION_SEPARATOR);
  if (at <= 0) return null;
  return { page: title.slice(0, at).trim(), section: title.slice(at + SECTION_SEPARATOR.length).trim() };
}

/** Label vectors on disk, so the catalog is embedded once rather than at every start. */
export class VectorCache {
  private constructor(
    private readonly file: string | null,
    private readonly vectors: Map<string, Float32Array>,
    private readonly log: Logger,
  ) {}

  /** A missing or damaged file starts an empty cache; `file` null keeps vectors in memory only. */
  static load(file: string | null, log: Logger = nullLogger): VectorCache {
    const vectors = new Map<string, Float32Array>();
    if (file) {
      try {
        const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, number[]>;
        for (const [text, v] of Object.entries(saved)) vectors.set(text, Float32Array.from(v));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("vector_cache_unreadable", { error: String(err) });
      }
    }
    return new VectorCache(file, vectors, log);
  }

  get(text: string): Float32Array | undefined {
    return this.vectors.get(text);
  }

  set(text: string, v: Float32Array): void {
    this.vectors.set(text, v);
  }

  /** Writes the vectors of `keep` only, so labels that left the catalog do not pile up. */
  save(keep: Iterable<string>): void {
    if (!this.file) return;
    const out: Record<string, number[]> = {};
    for (const text of keep) {
      const v = this.vectors.get(text);
      if (v) out[text] = Array.from(v);
    }
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      // Written aside, then renamed: a crash mid-write cannot leave a half file that loses every vector.
      writeFileSync(`${this.file}.tmp`, JSON.stringify(out));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      this.log.warn("vector_cache_write_failed", { error: String(err) });
    }
  }
}

interface Scored {
  choice: Choice;
  score: number;
  spelling: number;
  meaning: number;
}

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Thrown while the model downloads or the catalog is embedded, so the resolver matches by spelling meanwhile. */
export class ModelNotReadyError extends Error {
  constructor() {
    super("matching model not ready");
    this.name = "ModelNotReadyError";
  }
}

/** Decides on the device: spelling (fuzzy) plus meaning (a small embedding model); nothing is sent anywhere. */
export class LocalJudge implements Judge {
  /** Label texts asked for since start; the only ones written back to disk. */
  private readonly used = new Set<string>();
  private loading: Promise<Embedder> | null = null;
  private loaded = false;
  /** The running warm-up, and the catalog it was given (kept to retry after a failure). */
  private warming: Promise<void> | null = null;
  private warmChoices: Choice[] | null = null;
  private warmFailedAt = Number.NEGATIVE_INFINITY;
  /** Vectors embedded since the cache was last written. */
  private unsaved = 0;

  /** `load` runs once; after a failure the next request tries again (meanwhile the resolver falls back). */
  constructor(
    private readonly load: () => Promise<Embedder>,
    private readonly cache: VectorCache = VectorCache.load(null),
    private readonly log: Logger = nullLogger,
    private readonly now: () => number = Date.now,
  ) {}

  async judge(_input: string, items: JudgeItem[], profileLabels: string[]): Promise<JudgeResult> {
    // After a warm-up has been asked for, a request never waits on the download or the first catalog.
    if (this.warming) throw new ModelNotReadyError();
    if (this.warmChoices && !this.loaded) {
      if (this.now() - this.warmFailedAt >= WARM_RETRY_MS) this.warm(this.warmChoices).catch(() => {}); // Logged in warm().
      throw new ModelNotReadyError();
    }
    const started = performance.now();
    const embedder = await this.embedder();
    const out: ItemJudgement[] = [];
    for (const it of items) {
      const named = namedProfile(it.item, profileLabels);
      const queries = [it.item, ...(named ? [withoutProfile(it.item, named.phrase)] : [])].filter(Boolean);
      const queryVectors = await embedder.embed(queries);
      await this.fill(embedder, it.choices.map(choiceText));
      const found = this.judgement(await this.rank(embedder, queries, queryVectors, it.choices), named);
      const retry = !found.matched && !it.narrowed;
      out.push(retry ? ((await this.withoutOneWord(embedder, queries, queryVectors, it.choices, named)) ?? found) : found);
    }
    this.saveIfNew();
    return { items: out, model: LOCAL_MODEL_NAME, inputTokens: 0, latencyMs: Math.round(performance.now() - started) };
  }

  /** Loads the model and embeds every label ahead of the first request; requests fail fast until it is done. */
  async warm(choices: Choice[]): Promise<void> {
    this.warmChoices = choices;
    const run = (async () => {
      await this.fill(await this.embedder(), choices.map(choiceText));
      this.saveIfNew();
    })();
    this.warming = run;
    try {
      await run;
    } catch (err) {
      this.warmFailedAt = this.now();
      this.log.warn("match_warm_failed", { error: String(err), retryInMs: WARM_RETRY_MS });
      throw err;
    } finally {
      if (this.warming === run) this.warming = null;
    }
  }

  private embedder(): Promise<Embedder> {
    this.loading ??= this.load().then(
      (embedder) => {
        this.loaded = true;
        return embedder;
      },
      (err: unknown) => {
        this.loading = null;
        throw err;
      },
    );
    return this.loading;
  }

  /** Embeds the texts not cached yet. */
  private async fill(embedder: Embedder, texts: string[]): Promise<void> {
    for (const t of texts) this.used.add(t);
    const missing = [...new Set(texts.filter((t) => !this.cache.get(t)))];
    if (missing.length === 0) return;
    const vectors = await embedder.embed(missing);
    missing.forEach((t, i) => this.cache.set(t, vectors[i]!));
    this.unsaved += missing.length;
    this.log.info("labels_embedded", { count: missing.length });
  }

  private saveIfNew(): void {
    if (this.unsaved === 0) return;
    this.cache.save(this.used);
    this.unsaved = 0;
  }

  private hybrid(queries: string[], queryVectors: Float32Array[], text: string, spellAgainst: string): Omit<Scored, "choice"> {
    const v = this.cache.get(text);
    const spelling = Math.max(...queries.map((q) => fuzzyScore(q, spellAgainst)));
    const meaning = v ? Math.max(...queryVectors.map((q) => cosine(q, v))) : 0;
    return { spelling, meaning, score: (1 - MEANING_WEIGHT) * spelling + MEANING_WEIGHT * meaning };
  }

  /**
   * When the best entry is a page of a section (a course, a shared folder) and the item names the section
   * rather than that page, the section's homepage is meant, or else its most-visited page (listed first).
   */
  private async sectionLanding(
    embedder: Embedder,
    ranked: Scored[],
    choices: Choice[],
    score: (text: string, spellAgainst: string) => number,
  ): Promise<Scored | null> {
    const top = ranked[0];
    const parts = top && sectionOf(top.choice.label);
    if (!top || !parts) return null;
    const siblings = choices.filter((c) => sectionOf(c.label)?.section === parts.section);
    if (siblings.length < 2) return null;
    await this.fill(embedder, [parts.page, parts.section]);
    if (score(parts.page, parts.page) >= score(parts.section, parts.section)) return null;
    const landing = siblings.find((c) => LANDING_PAGE.test(sectionOf(c.label)!.page)) ?? siblings[0]!;
    return landing === top.choice ? null : { ...top, choice: landing };
  }

  /** Every choice scored against the queries, best first, with a section's landing page put first when meant. */
  private async rank(embedder: Embedder, queries: string[], queryVectors: Float32Array[], choices: Choice[]): Promise<Scored[]> {
    const score = (text: string, spellAgainst: string): Scored["score"] => this.hybrid(queries, queryVectors, text, spellAgainst).score;
    const ranked = choices
      .map((choice): Scored => ({ choice, ...this.hybrid(queries, queryVectors, choiceText(choice), choice.label) }))
      .sort((a, b) => b.score - a.score);
    const top = await this.sectionLanding(embedder, ranked, choices, score);
    return top ? [top, ...ranked.filter((r) => r.choice !== top.choice)] : ranked;
  }

  /**
   * For an item that matched nothing: the item without the one word no entry is spelled like ("english
   * brightspace" → "english"), when the rest is spelled like an entry's name. Meaning and abbreviations
   * are too loose here, so neither counts. Unsure, so the user confirms it.
   */
  private async withoutOneWord(
    embedder: Embedder,
    queries: string[],
    queryVectors: Float32Array[],
    choices: Choice[],
    named: { label: string } | null,
  ): Promise<ItemJudgement | null> {
    const words = normalise(queries.at(-1)!).split(" ");
    const spelled = (q: string) => choices.some((c) => fuzzyScore(q, c.label, false) >= MIN_SPELLING);
    const unknown = words.filter((w) => w.length >= MIN_LEFT_OUT && !spelled(w));
    if (words.length < 2 || unknown.length !== 1) return null;
    const rest = words.filter((w) => w !== unknown[0]).join(" ");
    if (rest.replace(/\s/g, "").length < MIN_REST || !spelled(rest)) return null;
    // The rest adds its spelling and meaning to the whole item's, which still ranks (a learned site's pages).
    const ranked = await this.rank(embedder, [...queries, rest], [...queryVectors, ...(await embedder.embed([rest]))], choices);
    // Entries spelled like the rest come first: a pick teaches the left-out word, so it must be one of them.
    const isSpelled = (r: Scored) => fuzzyScore(rest, r.choice.label, false) >= MIN_SPELLING;
    const found = this.judgement([...ranked.filter(isSpelled), ...ranked.filter((r) => !isSpelled(r))], named);
    return { ...found, matched: true, confidence: Math.min(found.confidence, WITHOUT_WORD_CONFIDENCE) };
  }

  private judgement(ranked: Scored[], named: { label: string } | null): ItemJudgement {
    const [top, second] = ranked;
    const margin = top ? top.score - (second?.score ?? 0) : 0;
    return {
      ranked: ranked.slice(0, MAX_RANKED).map((r) => ({ label: r.choice.label, p: r.score })),
      matched: top !== undefined && (top.spelling >= MIN_SPELLING || top.meaning >= MIN_MEANING),
      // An exact name is certain; otherwise a strong score that stands clear of the runner-up.
      confidence: top ? (top.spelling >= 1 ? 1 : Math.max(0, Math.min(1, top.score + margin))) : 0,
      profile: { label: named?.label ?? null, confidence: named ? 1 : 0 },
    };
  }
}
