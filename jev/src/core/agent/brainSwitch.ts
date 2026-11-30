// Which brain answers a request: Claude when Andrei chose it, a key is saved and today's limit is not reached;
// otherwise the local model. A request stays on the brain it began on, except that it leaves the cloud once the limit
// is passed mid-request. A cloud failure is passed on as it is (never retried, never re-asked of the local model) with
// a note saying why. The driver shows the note with the request's pill (takeNote). A failure to reach Claude at all
// (connection, timeout) sends new requests to the local model for CLOUD_DOWN_MS, so each one isn't left waiting on it.
import type { Logger } from "../log";
import { CloudBrainError, type CloudFailure } from "./claudeToolBrain";
import type { AgentMessage, BrainTurn, ToolBrain } from "./loop";
import { CLOUD_ONLY_TOOLS, type ToolSpec } from "./tools";

/** The cloud brain to use now, or why there is none. */
export type CloudChoice = { brain: ToolBrain } | { off: "setting" | "no_key" };

/** After Claude could not be reached, how long new requests go to the local model before Claude is tried again. */
export const CLOUD_DOWN_MS = 5 * 60_000;
const UNREACHABLE: readonly CloudFailure[] = ["connection", "timeout"];

export const BRAIN_NOTES: Readonly<Record<"no_key" | "limit" | "down" | CloudFailure, string>> = {
  no_key: "No Claude API key is saved, so the local model answered",
  limit: "Today's cloud limit is used up; using the local model",
  down: "Couldn't reach Claude a moment ago; using the local model",
  auth: "Claude refused the API key: check it on the PC page",
  rate_limit: "Claude's rate limit was hit: try again in a minute",
  busy: "Claude is busy right now: try again in a minute",
  http: "Claude's service returned an error",
  connection: "Couldn't reach Claude: check the internet connection",
  timeout: "Claude took too long to answer",
  bad_reply: "Claude's reply couldn't be used",
};

export interface SwitchingBrainDeps {
  local: ToolBrain;
  cloud(): CloudChoice;
  spend: { today(): number; day(): string };
  dailyUsd(): number;
  now(): number;
  log: Logger;
}

export class SwitchingBrain implements ToolBrain {
  private current: ToolBrain | null = null;
  private cloudNow = false;
  private note: string | null = null;
  private noKeyNoted = false;
  private limitNotedDay: string | null = null;
  /** Claude could not be reached: new requests go local until then (ms). */
  private downUntil = 0;
  private downNoted = false;

  constructor(private readonly deps: SwitchingBrainDeps) {}

  /** Whether the cloud brain answers the request now (look_at_screen's runner asks before it takes a picture). */
  get onCloud(): boolean {
    return this.cloudNow;
  }

  /** Whether a new request would go to the cloud brain now: Claude is chosen, a key is saved, under today's cap, reachable. */
  cloudFirst(): boolean {
    return !this.down() && !this.overLimit() && "brain" in this.deps.cloud();
  }

  /** The note for the request that just ended, once. */
  takeNote(): string | null {
    const note = this.note;
    this.note = null;
    return note;
  }

  async next(req: { messages: readonly AgentMessage[]; tools: readonly ToolSpec[] }): Promise<BrainTurn> {
    const fresh = !req.messages.some((m) => m.role === "assistant");
    if (fresh || this.current === null) this.choose();
    else if (this.cloudNow && this.overLimit()) this.toLocal();
    const brain = this.current!;
    try {
      // The local model is never shown a cloud-only tool, so it can't even name one.
      return await brain.next(this.cloudNow ? req : { ...req, tools: req.tools.filter((t) => !CLOUD_ONLY_TOOLS.includes(t.name)) });
    } catch (err) {
      if (this.cloudNow && err instanceof CloudBrainError) {
        this.note = BRAIN_NOTES[err.failure];
        if (UNREACHABLE.includes(err.failure)) {
          this.downUntil = this.deps.now() + CLOUD_DOWN_MS;
          this.downNoted = false;
          this.deps.log.warn("cloud_brain_down", { code: err.failure });
        }
      }
      throw err;
    }
  }

  private choose(): void {
    this.note = null;
    const choice = this.deps.cloud();
    if ("off" in choice) {
      if (choice.off === "no_key" && !this.noKeyNoted) {
        this.noKeyNoted = true;
        this.note = BRAIN_NOTES.no_key;
        this.deps.log.warn("cloud_brain_no_key", {});
      }
      this.use(this.deps.local, false);
      return;
    }
    if (this.overLimit()) {
      this.toLocal();
      return;
    }
    if (this.down()) {
      if (!this.downNoted) {
        this.downNoted = true;
        this.note = BRAIN_NOTES.down;
      }
      this.use(this.deps.local, false);
      return;
    }
    this.use(choice.brain, true);
  }

  private down(): boolean {
    return this.deps.now() < this.downUntil;
  }

  private overLimit(): boolean {
    return this.deps.spend.today() >= this.deps.dailyUsd();
  }

  private toLocal(): void {
    const day = this.deps.spend.day();
    if (this.limitNotedDay !== day) {
      this.limitNotedDay = day;
      this.note = BRAIN_NOTES.limit;
      this.deps.log.info("cloud_limit_reached", {});
    }
    this.use(this.deps.local, false);
  }

  private use(brain: ToolBrain, cloud: boolean): void {
    this.current = brain;
    this.cloudNow = cloud;
  }
}
