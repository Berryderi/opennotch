// Due reminders for the phone. They are handed out with every health answer and never taken away: the PC page remembers
// the last one it posted, and the phone shows each one once.

export const MAX_NOTICES = 10;
export const NOTICE_MAX_AGE_MS = 12 * 60 * 60_000;

export interface Notice {
  text: string;
  /** When it came due; only ever goes up, so it also names the reminder. */
  at: number;
}

export class Notices {
  private kept: Notice[] = [];
  private last = 0;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  add(text: string): void {
    this.last = Math.max(this.now(), this.last + 1);
    this.kept = [...this.kept, { text, at: this.last }].slice(-MAX_NOTICES);
  }

  list(): Notice[] {
    const oldest = this.now() - NOTICE_MAX_AGE_MS;
    this.kept = this.kept.filter((n) => n.at >= oldest);
    return [...this.kept];
  }
}
