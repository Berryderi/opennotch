import { BudgetExceededError, type BudgetBlock } from "./budget";
import type { CatalogIndex } from "./catalogIndex";
import { fuzzyRank } from "./fuzzy";
import type { Choice, ItemJudgement, Judge, JudgeResult } from "./jev";
import type { Logger } from "./log";
import { recall, type Remembered } from "./memory";
import { learnedIn, onSites, type LearnedWords } from "./relatedWords";
import { splitItems } from "./text";
import type { Entry, LearnedUse, Resolution, Source } from "./types";

/** At or above: open on Enter. Below: ask first. Initial value; tune with `npm run eval`. */
export const GREEN_THRESHOLD = 0.9;
/** Below this fuzzy score an item counts as unmatched. */
export const FUZZY_MIN = 0.35;
export const MAX_ALTERNATIVES = 5;
/** Keeps one request below Jev's 64k-token budget: ~7.7k tokens per item with ~430 entries, page sites described (measured 2026-09-23). */
export const MAX_ITEMS_PER_REQUEST = 7;

export interface ResolveResult {
  resolutions: Resolution[];
  offline: boolean;
  /** Set when the fallback was caused by the spending cap rather than an error. */
  budgetReached: BudgetBlock;
  jev: { model: string; inputTokens: number; latencyMs: number }[];
}

function groupsOf<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

const isEntry = (e: Entry | undefined): e is Entry => e !== undefined;
const choiceOf = (e: Entry): Choice => ({ label: e.label, description: e.description ?? null });

/** The pages an item is narrowed to by the learned words it contains. */
interface Scope {
  entries: Entry[];
  learned: LearnedUse[];
}
const foundIn = (e: Entry, profileDir: string): boolean => e.launch.type === "page" && e.launch.sources.some((s) => s.profileDir === profileDir);

export class Resolver {
  constructor(
    private readonly index: CatalogIndex,
    private readonly judge: Judge | null,
    private readonly remembered: () => Remembered,
    private readonly log: Logger,
    private readonly learned: () => LearnedWords = () => ({}),
  ) {}

  async resolve(input: string): Promise<ResolveResult> {
    const items = splitItems(input);
    const out: (Resolution | null)[] = items.map((item) => this.fromMemory(item));
    const result: ResolveResult = { resolutions: [], offline: false, budgetReached: null, jev: [] };
    const pending = out.flatMap((r, i) => (r ? [] : [i]));
    const scopes = items.map((item) => this.scopeFor(item));

    const groups = groupsOf(pending, MAX_ITEMS_PER_REQUEST);
    const judged = await Promise.all(groups.map((g) => this.tryJudge(input, g.map((i) => ({ item: items[i]!, scope: scopes[i]! })), result)));
    groups.forEach((group, k) => {
      const answer = judged[k];
      if (answer) result.jev.push({ model: answer.model, inputTokens: answer.inputTokens, latencyMs: answer.latencyMs });
      else result.offline = true;
      group.forEach((idx, n) => {
        const scope = scopes[idx]!;
        const resolution = answer ? this.fromJudgement(items[idx]!, answer.items[n]!, scope) : this.fromFuzzy(items[idx]!, scope);
        out[idx] = scope ? { ...resolution, learned: scope.learned } : resolution;
      });
    });

    result.resolutions = out.filter((r): r is Resolution => r !== null);
    return result;
  }

  /** Null when the item has no learned word, or its sites no longer have pages (history aged out). */
  private scopeFor(item: string): Scope | null {
    const found = learnedIn(item, this.learned());
    if (found.length === 0) return null;
    const entries = onSites(this.index.catalog.entries, [...new Set(found.flatMap((f) => f.hosts))]);
    return entries.length > 0 ? { entries, learned: found.map((f) => ({ word: f.word, sites: f.hosts })) } : null;
  }

  private async tryJudge(input: string, items: { item: string; scope: Scope | null }[], result: ResolveResult): Promise<JudgeResult | null> {
    if (!this.judge) return null;
    try {
      const asked = items.map(({ item, scope }) => ({ item, choices: scope ? scope.entries.map(choiceOf) : this.index.choices }));
      return await this.judge.judge(input, asked, this.index.profileLabels);
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        result.budgetReached = err.block;
        this.log.info("jev_budget_reached", { block: err.block });
      } else {
        this.log.warn("jev_failed", { error: String(err) });
      }
      return null;
    }
  }

  private fromMemory(item: string): Resolution | null {
    const option = recall(item, this.remembered(), this.index);
    return option ? { item, options: [option], source: "memory", confidence: 1, status: "green" } : null;
  }

  private fromJudgement(item: string, j: ItemJudgement, scope: Scope | null): Resolution {
    const named = j.profile.label ? this.index.profileByLabel(j.profile.label)?.dir : undefined;
    if (scope) {
      // Narrowed to a learned site: its pages are always offered, Jev's ranking first (spec: filter, not hint).
      const ranked = j.ranked.map((r) => this.index.find(r.label)).filter(isEntry).filter((e) => scope.entries.includes(e));
      const entries = [...ranked, ...scope.entries.filter((e) => !ranked.includes(e))].slice(0, MAX_ALTERNATIVES);
      return this.build(item, entries, named, "jev", j.confidence, j.matched && j.confidence >= GREEN_THRESHOLD);
    }
    const entries = j.matched ? j.ranked.map((r) => this.index.find(r.label)).filter(isEntry).slice(0, MAX_ALTERNATIVES) : [];
    return this.build(item, entries, named, "jev", j.confidence, j.confidence >= GREEN_THRESHOLD);
  }

  private fromFuzzy(item: string, scope: Scope | null): Resolution {
    if (scope) {
      const ranked = fuzzyRank(item, scope.entries.map((e) => e.label));
      const entries = ranked.slice(0, MAX_ALTERNATIVES).map((r) => this.index.find(r.label)).filter(isEntry);
      return this.build(item, entries, undefined, "fuzzy", ranked[0]?.p ?? 0, false);
    }
    const ranked = fuzzyRank(item, this.index.labels).filter((r) => r.p >= FUZZY_MIN);
    const entries = ranked.slice(0, MAX_ALTERNATIVES).map((r) => this.index.find(r.label)).filter(isEntry);
    const top = ranked[0]?.p ?? 0;
    return this.build(item, entries, undefined, "fuzzy", top, top >= 1);
  }

  private build(item: string, entries: Entry[], namedProfile: string | undefined, source: Source, confidence: number, confident: boolean): Resolution {
    const top = entries[0];
    if (!top) return { item, options: [], source, confidence, status: "none" };
    if (top.launch.type === "page" && namedProfile && !foundIn(top, namedProfile)) {
      // The named profile never visited this page: more likely a misheard account than a wish (spec §Design).
      const found = top.launch.sources[0]?.profileDir;
      const dirs = found ? [found, namedProfile] : [namedProfile];
      return { item, options: dirs.map((dir) => this.index.option([{ entry: top, profileDir: dir }])), source, confidence, status: "amber" };
    }
    if (top.launch.type === "website" && !(namedProfile ?? top.launch.defaultProfile)) {
      // No profile named and no site default: the user picks one each time (spec §2).
      const dirs = this.index.catalog.personalProfiles;
      const options =
        dirs.length > 0 ? dirs.map((dir) => this.index.option([{ entry: top, profileDir: dir }])) : [this.index.option([{ entry: top }])];
      return { item, options, source, confidence, status: "amber" };
    }
    const options = entries.map((e) => {
      const profileDir = this.profileFor(e, namedProfile);
      return this.index.option([profileDir === undefined ? { entry: e } : { entry: e, profileDir }]);
    });
    return { item, options, source, confidence, status: confident ? "green" : "amber" };
  }

  private profileFor(e: Entry, named: string | undefined): string | undefined {
    if (e.launch.type === "page") return named && foundIn(e, named) ? named : e.launch.sources[0]?.profileDir;
    if (e.launch.type !== "website") return undefined;
    return named ?? e.launch.defaultProfile ?? this.index.catalog.personalProfiles[0];
  }
}
