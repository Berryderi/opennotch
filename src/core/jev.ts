import { TypeSafeClient, type Questions, type SystemOneRequest } from "@typesafe-ai/sdk";
import { NONE, NOT_SPECIFIED, PAGE_PREFIX } from "./types";

/** Pinned: thresholds are tuned against this version; aliases move on release. */
export const JEV_MODEL = "jev-1.13.0";
/** Total time allowed for one Jev request before the local fallback takes over. */
export const JEV_BUDGET_MS = 2000;
/** Jev allows 255 options per Choice; leave room for `none`. */
export const MAX_OPTIONS_PER_QUESTION = 250;

/**
 * Page titles rarely name the site ("Homepage - COURSE-ALPHA-Applied Geometry-Carver" is a Brightspace
 * course), and without this note Jev answered "none" to "my business brightspace" (eval, 2026-09-23).
 */
export const PAGE_NOTE =
  "Entries named `Page: …` are web pages the user has visited, named by the page's title. A title often leaves out the website or app the page is on, so match the course, document or topic that `item` names.";

export interface RankedLabel {
  label: string;
  p: number;
}

export interface ItemJudgement {
  ranked: RankedLabel[];
  matched: boolean;
  confidence: number;
  profile: { label: string | null; confidence: number };
}

export interface JudgeResult {
  items: ItemJudgement[];
  model: string;
  inputTokens: number;
  latencyMs: number;
}

/** One catalog entry as Jev sees it: its label, and what it is when the label alone does not say. */
export interface Choice {
  label: string;
  description: string | null;
}

/** One typed item and the entries it may be (all of them, or only a learned word's site). */
export interface JudgeItem {
  item: string;
  choices: Choice[];
}

export interface Judge {
  judge(input: string, items: JudgeItem[], profileLabels: string[]): Promise<JudgeResult>;
}

/** The slice of the SDK client this module uses; lets tests pass a fake. */
export interface SystemOneClient {
  systemOne(
    request: { model: string; state: Record<string, string>; questions: Questions },
    options: { signal: AbortSignal; timeout: number; retry: { maxRetries: number } },
  ): PromiseLike<{ model: string; answers: Record<string, unknown>; usage: { input_tokens: number } }>;
}

interface ChoiceAnswer {
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
}

/** Equal-sized chunks, none larger than `max`. */
export function chunk<T>(xs: T[], max: number): T[][] {
  if (xs.length === 0) return [];
  const count = Math.ceil(xs.length / max);
  const size = Math.ceil(xs.length / count);
  return Array.from({ length: count }, (_, i) => xs.slice(i * size, (i + 1) * size));
}

export function buildQuestions(items: JudgeItem[], profileLabels: string[], maxPerQuestion = MAX_OPTIONS_PER_QUESTION): Questions {
  const questions: Questions = {};
  items.forEach(({ item, choices }, i) => {
    chunk(choices, maxPerQuestion).forEach((part, j) => {
      const criteria: Record<string, string | null> = Object.fromEntries(part.map((c) => [c.label, c.description]));
      criteria[NONE] = "Nothing in this list matches `item`";
      questions[`item${i}_chunk${j}`] = {
        type: "choice",
        instructions: {
          item,
          question: "Which entry does `item` ask to open?",
          ...(part.some((c) => c.label.startsWith(PAGE_PREFIX)) ? { pages: PAGE_NOTE } : {}),
        },
        criteria,
      };
    });
    if (profileLabels.length > 0) {
      const criteria: Record<string, string | null> = Object.fromEntries(profileLabels.map((l) => [l, null]));
      criteria[NOT_SPECIFIED] = "`item` does not name a Chrome profile or account";
      questions[`item${i}_profile`] = {
        type: "choice",
        instructions: { item, question: "Which Chrome profile or account does `item` ask to use?" },
        criteria,
      };
    }
  });
  return questions;
}

/** `chunkCounts[i]` is how many option chunks item i was asked. */
export function mergeAnswers(answers: Record<string, ChoiceAnswer | undefined>, chunkCounts: number[], withProfiles: boolean): ItemJudgement[] {
  return chunkCounts.map((chunkCount, i): ItemJudgement => {
    const perChunk = Array.from({ length: chunkCount }, (_, j) => answers[`item${i}_chunk${j}`]).filter(
      (a): a is ChoiceAnswer => a !== undefined,
    );
    const best = perChunk
      .filter((a) => a.choice !== NONE)
      .sort((a, b) => (b.probabilities[b.choice] ?? 0) - (a.probabilities[a.choice] ?? 0))[0];
    const others = perChunk
      .flatMap((a) => Object.entries(a.probabilities))
      .filter(([label]) => label !== NONE && label !== best?.choice)
      .map(([label, p]) => ({ label, p }))
      .sort((a, b) => b.p - a.p);
    const profile = withProfiles ? answers[`item${i}_profile`] : undefined;
    return {
      ranked: best ? [{ label: best.choice, p: best.probabilities[best.choice] ?? 0 }, ...others] : others,
      matched: best !== undefined,
      confidence: best?.confidence ?? 0,
      profile: {
        label: profile && profile.choice !== NOT_SPECIFIED ? profile.choice : null,
        confidence: profile?.confidence ?? 0,
      },
    };
  });
}

export class JevJudge implements Judge {
  constructor(
    private readonly client: SystemOneClient,
    private readonly budgetMs = JEV_BUDGET_MS,
  ) {}

  async judge(input: string, items: JudgeItem[], profileLabels: string[]): Promise<JudgeResult> {
    const chunkCounts = items.map((it) => chunk(it.choices, MAX_OPTIONS_PER_QUESTION).length);
    if (chunkCounts.every((n) => n === 0)) {
      return { items: mergeAnswers({}, chunkCounts, false), model: JEV_MODEL, inputTokens: 0, latencyMs: 0 };
    }
    const started = performance.now();
    const response = await this.client.systemOne(
      { model: JEV_MODEL, state: { launcher_request: input }, questions: buildQuestions(items, profileLabels) },
      { signal: AbortSignal.timeout(this.budgetMs), timeout: this.budgetMs, retry: { maxRetries: 1 } },
    );
    return {
      items: mergeAnswers(response.answers as Record<string, ChoiceAnswer>, chunkCounts, profileLabels.length > 0),
      model: response.model,
      inputTokens: response.usage.input_tokens,
      latencyMs: Math.round(performance.now() - started),
    };
  }
}

/** No key → no judge; the resolver then runs on local matching only. */
export function createJudge(apiKey: string | undefined): Judge | null {
  if (!apiKey) return null;
  const client = new TypeSafeClient({ apiKey, defaultModel: JEV_MODEL, logLevel: "off" });
  return new JevJudge({
    systemOne: (request, options) => client.systemOne(request as unknown as SystemOneRequest, options),
  });
}
