// Aim test v2 (`--gaze-aim-test` in cursor mode): real HTML buttons of several sizes on every display, clicked through
// cursor mode's own pipeline (snapping, the cue, the helper's real click). Main runs the targets and the timing; the
// test windows only draw buttons and say which one received a real click. Browser-safe.

/** Button sizes in CSS px; the smallest is the spec's "~24 px". */
export const AIM2_SIZES = [24, 32, 48] as const;
/** Targets per run: three of each size, alternating displays. */
export const AIM2_TARGETS = 9;
/** A target not clicked within this counts as timed out (v1's value). */
export const AIM2_TIMEOUT_MS = 8000;
/** Pause between targets (v1's value). */
export const AIM2_PAUSE_MS = 250;
/** Buttons per cluster side: 3 × 3, so every target has neighbours all round. */
const CLUSTER_SIDE = 3;
/** Space between neighbouring buttons: tight, like a toolbar. */
const GAP_PX = 8;
/** Kept clear at each window edge (the taskbar sits over the bottom of the primary). */
const MARGIN_PX = 80;
/** Where the clusters sit across a window, as fractions (a 3 × 3 grid of clusters). */
const CLUSTER_FRACTIONS = [0.15, 0.5, 0.85];
/** Spreads each run's target within its cluster: coprime with the 9 buttons of a cluster. */
const RUN_STRIDE = 7;
const TARGET_STRIDE = 5;
const FILE_PREFIX = "gaze-aim2-";

export interface AimButton {
  /** Unique across every display in the run, and equal to the button's index. */
  id: number;
  display: number;
  size: number;
  /** Top-left, in that display's window px. */
  x: number;
  y: number;
  /** Its cluster's index on its display. */
  cluster: number;
}

export interface Aim2TargetResult {
  target: number;
  display: number;
  size: number;
  hit: boolean;
  /** The button that received the click; null when none came in time. */
  clicked: number | null;
  /** From the target showing to its click landing (the cue included); null when it timed out. */
  ms: number | null;
  timedOut: boolean;
  /** Cues cancelled on this target before its click (the head moved off). */
  cancels: number;
}

export interface Aim2Summary {
  /** "hits/targets". */
  hits: string;
  medianHitMs: number | null;
  wrong: number;
  timedOut: number;
  /** Size in px → "hits/targets" of that size. */
  bySize: Record<string, string>;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** Nine 3 × 3 clusters of buttons on each display, sizes cycling 24/32/48 by cluster. `w`/`h`: the window's px. */
export function aimButtons(displays: readonly { id: number; w: number; h: number }[]): AimButton[] {
  const buttons: AimButton[] = [];
  for (const d of displays) {
    let cluster = 0;
    for (const fy of CLUSTER_FRACTIONS) {
      for (const fx of CLUSTER_FRACTIONS) {
        const size = AIM2_SIZES[cluster % AIM2_SIZES.length]!;
        const span = CLUSTER_SIDE * size + (CLUSTER_SIDE - 1) * GAP_PX;
        const left = clamp(Math.round(fx * d.w - span / 2), MARGIN_PX, d.w - MARGIN_PX - span);
        const top = clamp(Math.round(fy * d.h - span / 2), MARGIN_PX, d.h - MARGIN_PX - span);
        for (let row = 0; row < CLUSTER_SIDE; row++) {
          for (let col = 0; col < CLUSTER_SIDE; col++) {
            buttons.push({ id: buttons.length, display: d.id, size, x: left + col * (size + GAP_PX), y: top + row * (size + GAP_PX), cluster });
          }
        }
        cluster++;
      }
    }
  }
  return buttons;
}

/** Target k is on display k mod n, of size k mod 3; its cluster and its place in the cluster follow from the run. */
export function pickAim2Targets(buttons: readonly AimButton[], run: number): number[] {
  const displays = [...new Set(buttons.map((b) => b.display))];
  const targets: number[] = [];
  for (let k = 0; k < AIM2_TARGETS; k++) {
    const display = displays[k % displays.length]!;
    const size = AIM2_SIZES[k % AIM2_SIZES.length]!;
    const clusters = [...new Set(buttons.filter((b) => b.display === display && b.size === size).map((b) => b.cluster))];
    const cluster = clusters[(run + k) % clusters.length]!;
    const inCluster = buttons.filter((b) => b.display === display && b.cluster === cluster);
    targets.push(inCluster[(run * RUN_STRIDE + k * TARGET_STRIDE) % inCluster.length]!.id);
  }
  return targets;
}

/** v1's summary rule: the median is hitTimes[floor(n/2)] over hits only (the upper middle for an even count). */
export function summariseAim2(results: readonly Aim2TargetResult[]): Aim2Summary {
  const hitTimes = results
    .filter((r) => r.hit)
    .map((r) => r.ms as number)
    .sort((a, b) => a - b);
  const bySize: Record<string, string> = {};
  for (const size of AIM2_SIZES) {
    const ofSize = results.filter((r) => r.size === size);
    if (ofSize.length > 0) bySize[String(size)] = `${ofSize.filter((r) => r.hit).length}/${ofSize.length}`;
  }
  return {
    hits: `${hitTimes.length}/${results.length}`,
    medianHitMs: hitTimes[Math.floor(hitTimes.length / 2)] ?? null,
    wrong: results.filter((r) => !r.hit && !r.timedOut).length,
    timedOut: results.filter((r) => r.timedOut).length,
    bySize,
  };
}

/** `gaze-aim2-<ISO time>.json`, with ":" and "." replaced (neither belongs in a Windows file name). */
export function aim2FileName(when: Date): string {
  return `${FILE_PREFIX}${when.toISOString().replace(/[:.]/g, "-")}.json`;
}

/** One run as main keeps it: which target is up, when it was shown, and what happened to each. */
export class Aim2Run {
  readonly results: Aim2TargetResult[] = [];
  private index = 0;
  private shownAt = 0;
  private cancels = 0;

  constructor(
    private readonly buttons: readonly AimButton[],
    private readonly targets: readonly number[],
  ) {}

  get done(): boolean {
    return this.index >= this.targets.length;
  }

  /** The button to click now, or null once the run is over. */
  current(): AimButton | null {
    return this.done ? null : this.buttons[this.targets[this.index]!]!;
  }

  show(now: number): void {
    this.shownAt = now;
    this.cancels = 0;
  }

  cancelled(): void {
    if (!this.done) this.cancels++;
  }

  /** A real click landed on button `id`: a hit or a wrong button, and the next target. A click just past the time-out counts at the limit. */
  clicked(id: number, now: number): void {
    if (this.done) return;
    this.record({ hit: id === this.targets[this.index], clicked: id, ms: Math.min(Math.round(now - this.shownAt), AIM2_TIMEOUT_MS), timedOut: false });
  }

  timedOut(): void {
    if (this.done) return;
    this.record({ hit: false, clicked: null, ms: null, timedOut: true });
  }

  private record(outcome: Pick<Aim2TargetResult, "hit" | "clicked" | "ms" | "timedOut">): void {
    const target = this.current()!;
    this.results.push({ target: target.id, display: target.display, size: target.size, ...outcome, cancels: this.cancels });
    this.index++;
  }
}

// ---------- the test windows' messages ----------

export type AimKey = "space" | "escape" | "r" | "c";
const AIM_KEYS: readonly string[] = ["space", "escape", "r", "c"] satisfies AimKey[];

export interface AimShowPayload {
  /** This window's buttons only. */
  buttons: AimButton[];
  /** The target's id if it is on this window, else null. */
  target: number | null;
  hint: string | null;
}

export interface AimMainToPage {
  "aim:show": AimShowPayload;
}

export interface AimPageToMain {
  "aim:ready": Record<string, never>;
  "aim:key": { key: AimKey };
  "aim:clicked": { id: number };
}

/** `window.gazeAim` in the test window (src/gaze/aimPreload.ts). */
export interface AimBridge {
  ready(): void;
  key(payload: { key: AimKey }): void;
  clicked(payload: { id: number }): void;
  onShow(callback: (payload: AimShowPayload) => void): void;
}

export function parseAimKey(raw: unknown): AimKey | null {
  if (typeof raw !== "object" || raw === null) return null;
  const key = (raw as Record<string, unknown>).key;
  return typeof key === "string" && AIM_KEYS.includes(key) ? (key as AimKey) : null;
}

/** A click is only believed for a button that window actually shows. */
export function parseAimClicked(raw: unknown, ids: ReadonlySet<number>): number | null {
  if (typeof raw !== "object" || raw === null) return null;
  const id = (raw as Record<string, unknown>).id;
  return typeof id === "number" && ids.has(id) ? id : null;
}
