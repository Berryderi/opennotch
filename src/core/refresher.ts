/**
 * Holds a value that is costly to build (the catalog) and keeps it fresh without making anyone wait:
 * a stale value is rebuilt in the background and swapped in when ready.
 */
export class Refresher<T> {
  private value: Promise<T>;
  private builtAt: number;
  private rebuilding = false;
  /** Bumped by refreshNow, so a background build started earlier cannot replace a newer one. */
  private generation = 0;

  constructor(
    private readonly build: () => Promise<T>,
    private readonly maxAgeMs: number,
    private readonly now: () => number = Date.now,
    private readonly onError: (err: unknown) => void = () => {},
  ) {
    this.value = build();
    this.builtAt = now();
  }

  current(): Promise<T> {
    return this.value;
  }

  /** Rebuild now; reads from here on wait for the new value. */
  refreshNow(): void {
    this.generation += 1;
    this.value = this.build();
    this.builtAt = this.now();
  }

  /** If the value is older than maxAgeMs, rebuild in the background; reads keep the old value meanwhile. */
  refreshIfStale(): void {
    if (this.rebuilding || this.now() - this.builtAt <= this.maxAgeMs) return;
    this.rebuilding = true;
    const generation = this.generation;
    this.build()
      .then(
        (fresh) => {
          if (generation !== this.generation) return;
          this.value = Promise.resolve(fresh);
          this.builtAt = this.now();
        },
        (err: unknown) => this.onError(err),
      )
      .finally(() => {
        this.rebuilding = false;
      });
  }
}
