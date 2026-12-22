import { describe, expect, it } from "vitest";
import { SPEECH_RETRY_MS, SpeechFetch, speechWaitText } from "../src/core/speechFetch";

/** A download the test finishes or fails by hand, and timers it fires by hand. */
function rig() {
  let ready = false;
  const calls: Array<{ progress(f: number): void; done(): void; fail(err: unknown): void }> = [];
  const timers: Array<{ ms: number; fn: () => void; cancelled: boolean }> = [];
  const logged: string[] = [];
  const fetcher = new SpeechFetch({
    ready: () => ready,
    download: (onProgress) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ progress: onProgress, done: () => ((ready = true), resolve()), fail: reject });
      }),
    after: (ms, fn) => {
      const timer = { ms, fn, cancelled: false };
      timers.push(timer);
      return () => void (timer.cancelled = true);
    },
    log: { info: (e) => void logged.push(e), warn: () => {}, error: (e) => void logged.push(e) },
  });
  return { fetcher, calls, timers, logged, live: () => timers.filter((t) => !t.cancelled), setReady: () => void (ready = true) };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("first-run speech model download", () => {
  it("starts by itself when the model is missing, and only once", () => {
    const r = rig();
    r.fetcher.ensure();
    r.fetcher.ensure();
    void r.fetcher.download();
    expect(r.calls).toHaveLength(1);
  });

  it("does nothing when the model is there", () => {
    const r = rig();
    r.setReady();
    r.fetcher.ensure();
    expect(r.calls).toHaveLength(0);
    expect(r.fetcher.status()).toEqual({ state: "ready" });
  });

  it("says how far it is", () => {
    const r = rig();
    r.fetcher.ensure();
    r.calls[0]!.progress(0.4);
    expect(r.fetcher.status()).toEqual({ state: "downloading", fraction: 0.4 });
  });

  it("tries again after a failure, waiting longer each time, without blocking anything", async () => {
    const r = rig();
    r.fetcher.ensure();
    for (let attempt = 0; attempt < SPEECH_RETRY_MS.length + 1; attempt++) {
      r.calls[attempt]!.fail(new Error("fetch failed"));
      await settle();
      expect(r.fetcher.status()).toEqual({ state: "failed" });
      const [timer] = r.live();
      expect(timer!.ms).toBe(SPEECH_RETRY_MS[Math.min(attempt, SPEECH_RETRY_MS.length - 1)]);
      timer!.cancelled = true;
      timer!.fn();
      expect(r.calls).toHaveLength(attempt + 2);
    }
  });

  it("a command retries at once and drops the pending timer", async () => {
    const r = rig();
    r.fetcher.ensure();
    r.calls[0]!.fail(new Error("fetch failed"));
    await settle();
    r.fetcher.ensure();
    expect(r.calls).toHaveLength(2);
    expect(r.live()).toEqual([]);
  });

  it("hands a failure to whoever waits on download()", async () => {
    const r = rig();
    const waiting = r.fetcher.download();
    r.calls[0]!.fail(new Error("ENOSPC"));
    await expect(waiting).rejects.toThrow("ENOSPC");
  });

  it("stop() ends the retries", async () => {
    const r = rig();
    r.fetcher.ensure();
    r.fetcher.stop();
    r.calls[0]!.fail(new Error("fetch failed"));
    await settle();
    expect(r.live()).toEqual([]);
  });
});

describe("what the phone is told before the model is ready", () => {
  it("still downloading: first start only, the size, and how far", () => {
    expect(speechWaitText({ state: "downloading", fraction: 0.4 })).toBe(
      "I'm still downloading my speech model (first start only, about 660 MB, 40% so far). Try again in a few minutes.",
    );
  });

  it("failed: what to check", () => {
    expect(speechWaitText({ state: "failed" })).toBe(
      "I couldn't download my speech model. Check the PC's internet connection and free disk space (it needs about 660 MB). I'm trying again now.",
    );
  });
});
