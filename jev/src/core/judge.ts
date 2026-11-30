/** What a judge decides for each typed item; LocalJudge is the only one, on the device. */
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

/** One catalog entry as the judge sees it: its label, and what it is when the label alone does not say. */
export interface Choice {
  label: string;
  description: string | null;
}

/** One typed item and the entries it may be (all of them, or only a learned word's site). */
export interface JudgeItem {
  item: string;
  choices: Choice[];
  /** The choices are a learned word's site: they are all offered anyway, so the judge only ranks them. */
  narrowed?: boolean;
}

export interface Judge {
  judge(input: string, items: JudgeItem[], profileLabels: string[]): Promise<JudgeResult>;
}
