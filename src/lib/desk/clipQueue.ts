// The PC page's turn-taking for the phone's clips (no imports, erasable TypeScript, so node --test runs it). Commands
// run one after another. A clip that arrives while one runs is sent at once, marked early, so that "stop" never waits:
// jev acts on it only when it is a stop, and otherwise says it is busy and the clip waits its turn.

/** As many as the server keeps of a phone's clips. */
export const KEEP_WAITING = 10;

export type ClipOutcome<A> = { answer: A; error?: never; dropped?: never } | { error: unknown; answer?: never; dropped?: never } | { dropped: "stopped" | "full" | "late"; answer?: never; error?: never };

/** run()'s answer when a stop arrived before the clip was sent. */
export const NOT_SENT: unique symbol = Symbol("not sent");

export interface ClipQueuePorts<C, A> {
  /** A command's turn. `stopped` is asked right before sending: the PC can't stop what has not reached it yet. */
  run(clip: C, stopped: () => boolean): Promise<A | typeof NOT_SENT>;
  /** Sent while another runs: resolves only when jev took it as a stop. */
  early(clip: C): Promise<A>;
  /** Did that stop something? Not when it only said no to one step, or came too late. */
  stops(answer: A): boolean;
  /** Said too long ago to be run now. */
  expired?(clip: C): boolean;
  isBusy(err: unknown): boolean;
  /** The clip's number: a later clip has a higher one. */
  id?(clip: C): number;
  /** The phone's Stop button: the number of the clip it was pressed for, else undefined. */
  stopFor?(clip: C): number | undefined;
  /** Tells the phone how one clip ended. */
  done(clip: C, outcome: ClipOutcome<A>): Promise<void>;
}

export class ClipQueue<C, A> {
  private waiting: C[] = [];
  private running = false;
  private checking = false;
  /** Which command's turn it is, and the last one a stop was for. */
  private turn = 0;
  private stoppedTurn = 0;
  /** The number of the newest command that got its turn. */
  private newest = 0;

  private readonly ports: ClipQueuePorts<C, A>;

  constructor(ports: ClipQueuePorts<C, A>) {
    this.ports = ports;
  }

  /** Resolves once the clip has a place: running, waiting, or answered. Call for one clip at a time. */
  async add(clip: C): Promise<void> {
    const stopFor = this.ports.stopFor?.(clip);
    // Pressed for an older command than the newest one started: it must not stop that one.
    if (stopFor !== undefined && stopFor < this.newest) {
      await this.ports.done(clip, { dropped: "late" });
      return;
    }
    // The Stop button is never a command of its own: with nothing running it still only tries to stop.
    if (stopFor === undefined && !this.running && this.waiting.length === 0) {
      void this.take(clip);
      return;
    }
    this.checking = true;
    const during = this.running ? this.turn : 0;
    let stopped: A;
    try {
      stopped = await this.ports.early(clip);
    } catch (error) {
      if (!this.ports.isBusy(error)) await this.ports.done(clip, { error });
      else {
        this.waiting.push(clip);
        if (this.waiting.length > KEEP_WAITING) await this.ports.done(this.waiting.shift()!, { dropped: "full" });
      }
      this.checking = false;
      this.next();
      return;
    }
    if (this.ports.stops(stopped)) {
      // The one running may still be on its way to the PC. Never a later one: `during` names the turn the stop came in.
      if (during) this.stoppedTurn = during;
      // What was said before the stop and has not started is not wanted any more.
      for (const dropped of this.waiting.splice(0)) await this.ports.done(dropped, { dropped: "stopped" });
    }
    await this.ports.done(clip, { answer: stopped });
    this.checking = false;
    this.next();
  }

  /** Forgets what waits, without answering: a new pairing code, or the page stopped listening. */
  clear(): void {
    this.waiting = [];
    this.newest = 0; // a new pairing code numbers its clips again
  }

  private async take(clip: C): Promise<void> {
    this.running = true;
    const turn = ++this.turn;
    this.newest = this.ports.id?.(clip) ?? this.newest;
    let outcome: ClipOutcome<A>;
    try {
      if (this.ports.expired?.(clip)) outcome = { dropped: "late" };
      else {
        const answer = await this.ports.run(clip, () => this.stoppedTurn === turn);
        outcome = answer === NOT_SENT ? { dropped: "stopped" } : { answer };
      }
    } catch (error) {
      outcome = { error };
    }
    try {
      await this.ports.done(clip, outcome);
    } finally {
      this.running = false;
      this.next();
    }
  }

  private next(): void {
    if (this.running || this.checking) return;
    const clip = this.waiting.shift();
    if (clip !== undefined) void this.take(clip);
  }
}
