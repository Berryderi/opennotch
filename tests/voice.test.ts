import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanTranscript, serially, VoiceEngine, type WorkerHandle, type WorkerReply, type WorkerRequest } from "../src/core/voice";
import { nullLogger } from "../src/core/log";

describe("cleanTranscript", () => {
  it("turns sentence breaks into commas so each spoken sentence is its own item", () => {
    expect(cleanTranscript("Chrome on my school account. Spatifi. Discord and Rocket League.")).toBe(
      "Chrome on my school account, Spatifi, Discord and Rocket League",
    );
  });

  it("keeps dots inside names and drops trailing punctuation and spaces", () => {
    expect(cleanTranscript("  open claude.ai and notepad!  ")).toBe("open claude.ai and notepad");
  });

  it("does not double up commas", () => {
    expect(cleanTranscript("Spotify, . Discord?")).toBe("Spotify, Discord");
  });

  it("returns an empty string for silence", () => {
    expect(cleanTranscript(" . ")).toBe("");
  });
});

/** A worker that records what it was sent and replies when told to. */
class FakeWorker implements WorkerHandle {
  sent: WorkerRequest[] = [];
  killed = false;
  private message: (m: WorkerReply) => void = () => {};
  private exit: (code: number) => void = () => {};
  postMessage(m: WorkerRequest): void {
    this.sent.push(m);
  }
  onMessage(cb: (m: WorkerReply) => void): void {
    this.message = cb;
  }
  onExit(cb: (code: number) => void): void {
    this.exit = cb;
  }
  kill(): void {
    this.killed = true;
    this.exit(0);
  }
  reply(m: WorkerReply): void {
    this.message(m);
  }
  crash(code: number): void {
    this.exit(code);
  }
}

const TIMEOUT_MS = 15_000;
const IDLE_MS = 300_000;
const samples = new Float32Array([0.1, -0.1]);

describe("VoiceEngine", () => {
  let workers: FakeWorker[];
  let engine: VoiceEngine;
  beforeEach(() => {
    vi.useFakeTimers();
    workers = [];
    engine = new VoiceEngine(() => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    }, nullLogger, { timeoutMs: TIMEOUT_MS, idleMs: IDLE_MS });
  });
  afterEach(() => vi.useRealTimers());

  it("starts the worker on warm, and reuses it for transcribing", async () => {
    engine.warm();
    expect(workers).toHaveLength(1);
    const text = engine.transcribe(samples);
    expect(workers).toHaveLength(1);
    const req = workers[0]!.sent[0]!;
    workers[0]!.reply({ id: req.id, text: "Spotify. Discord." });
    await expect(text).resolves.toBe("Spotify, Discord");
  });

  it("rejects with the worker's error", async () => {
    const text = engine.transcribe(samples);
    workers[0]!.reply({ id: workers[0]!.sent[0]!.id, error: "model files missing" });
    await expect(text).rejects.toThrow("model files missing");
  });

  it("gives up after the timeout, kills the worker and starts a fresh one next time", async () => {
    const text = engine.transcribe(samples);
    vi.advanceTimersByTime(TIMEOUT_MS);
    await expect(text).rejects.toThrow(/took longer/);
    expect(workers[0]!.killed).toBe(true);
    engine.warm();
    expect(workers).toHaveLength(2);
  });

  it("rejects pending work when the worker crashes", async () => {
    const text = engine.transcribe(samples);
    workers[0]!.crash(3);
    await expect(text).rejects.toThrow(/stopped/);
  });

  it("stops the worker after the idle time, but not while it is working", async () => {
    const shortIdleMs = 1000;
    const quick = new VoiceEngine(() => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    }, nullLogger, { timeoutMs: TIMEOUT_MS, idleMs: shortIdleMs });
    quick.warm();
    const text = quick.transcribe(samples);
    vi.advanceTimersByTime(shortIdleMs * 2);
    expect(workers[0]!.killed).toBe(false);
    workers[0]!.reply({ id: workers[0]!.sent[0]!.id, text: "notepad" });
    await text;
    vi.advanceTimersByTime(shortIdleMs - 1);
    expect(workers[0]!.killed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(workers[0]!.killed).toBe(true);
  });

  it("ignores the exit of a worker it already replaced", async () => {
    engine.warm();
    const first = workers[0]!;
    engine.stop();
    const text = engine.transcribe(samples);
    first.crash(1);
    workers[1]!.reply({ id: workers[1]!.sent[0]!.id, text: "steam" });
    await expect(text).resolves.toBe("steam");
  });
});

describe("serially", () => {
  it("runs each job after the one before, so answers come back in the order asked", async () => {
    const run = serially();
    const finished: string[] = [];
    const job = (name: string, ms: number) => run(() => new Promise<string>((r) => setTimeout(() => r(name), ms)));
    const long = job("long phrase", 30).then((n) => finished.push(n));
    const short = job("short phrase", 1).then((n) => finished.push(n));
    await Promise.all([long, short]);
    expect(finished).toEqual(["long phrase", "short phrase"]);
  });

  it("keeps going after a job fails", async () => {
    const run = serially();
    const failed = run(() => Promise.reject(new Error("stuck")));
    await expect(failed).rejects.toThrow("stuck");
    await expect(run(() => Promise.resolve("next"))).resolves.toBe("next");
  });
});
