// When to stop recording VoiceOS's spoken reply on the Mac (brief: desk-lock.md "Extension (14:21)", tuned after b4's
// test: a constant background noise never read as silence with a fixed threshold, so the threshold is ADAPTIVE).
// PURE (no imports, erasable TypeScript only) so node --test runs it directly.
//   - The first 300 ms after the clip ends measure the room's noise floor (nothing counts as sound yet).
//   - "Sound" = level above max(floor * 2.5, a fixed minimum); silence is counted only after the first sound.
//   - Stop and SEND after 1.2 s below the threshold following a sound, or at 10 s in all.
//   - Stop and send NOTHING when no sound came within 6 s.

export const REPLY_RULES = {
  calibrationMs: 300,
  floorFactor: 2.5,
  minLevel: 0.02,
  silenceMs: 1200,
  maxMs: 10_000,
  firstSoundWithinMs: 6000,
} as const;

export type ReplyClock = {
  startedAt: number;
  now: number;
  /** First time the level was above the threshold; null while nothing has been heard. */
  firstSoundAt: number | null;
  /** Latest time the level was above the threshold. */
  lastSoundAt: number | null;
};
export type ReplyDecision = "continue" | "send" | "discard";

export function replyDecision(c: ReplyClock, rules: { silenceMs: number; maxMs: number; firstSoundWithinMs: number } = REPLY_RULES): ReplyDecision {
  const elapsed = c.now - c.startedAt;
  if (c.firstSoundAt === null) return elapsed >= rules.firstSoundWithinMs ? "discard" : "continue";
  if (elapsed >= rules.maxMs) return "send";
  return c.now - (c.lastSoundAt ?? c.firstSoundAt) >= rules.silenceMs ? "send" : "continue";
}

/** The noise floor: the mean of the levels measured during calibration (0 when none were measured). */
export function noiseFloor(levels: readonly number[]): number {
  return levels.length ? levels.reduce((a, b) => a + b, 0) / levels.length : 0;
}

/** The level above which a sample counts as sound, for a measured floor. */
export function soundThreshold(floor: number, rules: { floorFactor: number; minLevel: number } = REPLY_RULES): number {
  return Math.max(floor * rules.floorFactor, rules.minLevel);
}

/** Root-mean-square of a block of samples in [-1, 1]. */
export function rms(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}
