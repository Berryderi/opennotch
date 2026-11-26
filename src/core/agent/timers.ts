// The agent's timers (brief more-tools item 10, 2026-11-25): "remind me in 10 minutes to check the oven". One store
// for the whole app, so a timer outlives voice control turning off; it lives in memory only, so it is lost when the
// launcher quits (the pill and the model are told). When one comes due the app shows a tray balloon, and the pill
// when voice control is on. Pure: the clock and the callback are ports.

/** "A handful at once": more is a list of chores, not a timer. */
export const MAX_TIMERS = 5;
const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;
/** A day at most: past that the launcher has likely been restarted, and the timer is gone anyway. */
export const MAX_TIMER_MS = 24 * HOUR;

export interface Timer {
  id: number;
  /** When it comes due, ms since the epoch. */
  dueAt: number;
  /** How long it was set for. */
  ms: number;
  /** What to remind about, in the owner's words; null for a plain timer. */
  about: string | null;
}

export interface TimerDeps {
  now(): number;
  /** Calls `fn` after `ms`; returns a cancel. */
  after(ms: number, fn: () => void): () => void;
  /** A timer came due: show it (the tray balloon, the pill). */
  due(timer: Timer): void;
}

export class AgentTimers {
  private readonly live = new Map<number, { timer: Timer; cancel: () => void }>();
  private nextId = 1;

  constructor(private readonly deps: TimerDeps) {}

  set(ms: number, about: string | null): { ok: true; timer: Timer } | { ok: false; reason: string } {
    if (!(ms >= SECOND)) return { ok: false, reason: "A timer is at least 1 second." };
    if (ms > MAX_TIMER_MS) return { ok: false, reason: "A timer is at most 24 hours." };
    if (this.live.size >= MAX_TIMERS) return { ok: false, reason: `There are already ${MAX_TIMERS} timers: cancel one first.` };
    const timer: Timer = { id: this.nextId, dueAt: this.deps.now() + ms, ms, about };
    this.nextId += 1;
    const cancel = this.deps.after(ms, () => {
      if (!this.live.delete(timer.id)) return;
      this.deps.due(timer);
    });
    this.live.set(timer.id, { timer, cancel });
    return { ok: true, timer };
  }

  /** The timers still to come, soonest first. */
  list(): Timer[] {
    return [...this.live.values()].map((l) => l.timer).sort((a, b) => a.dueAt - b.dueAt);
  }

  cancel(id: number): boolean {
    const found = this.live.get(id);
    if (!found) return false;
    found.cancel();
    this.live.delete(id);
    return true;
  }

  cancelAll(): number {
    const n = this.live.size;
    for (const id of [...this.live.keys()]) this.cancel(id);
    return n;
  }
}

const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "1 hour 30 minutes", "45 seconds": the largest two units that are not zero. */
export function durationWords(ms: number): string {
  const total = Math.round(ms / SECOND);
  const h = Math.floor(total / (HOUR / SECOND));
  const m = Math.floor((total % (HOUR / SECOND)) / 60);
  const s = total % 60;
  const parts = [h > 0 ? unit(h, "hour") : "", m > 0 ? unit(m, "minute") : "", s > 0 ? unit(s, "second") : ""].filter((p) => p !== "");
  return parts.slice(0, 2).join(" ") || "0 seconds";
}

/** "22:51", local time. */
export function clockTime(ms: number): string {
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** What the balloon and the pill say when it comes due. */
export function timerDueText(t: Timer): string {
  return t.about !== null ? `Reminder: ${t.about}` : `Your ${durationWords(t.ms)} timer is done`;
}
