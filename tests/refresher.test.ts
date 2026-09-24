import { describe, expect, it } from "vitest";
import { Refresher } from "../src/core/refresher";

/** A build the test finishes by hand, so "still running" is observable. */
function builds() {
  const pending: { resolve: (v: string) => void; reject: (e: Error) => void }[] = [];
  let n = 0;
  const build = () => {
    n += 1;
    const label = `build ${n}`;
    return new Promise<string>((resolve, reject) => pending.push({ resolve: () => resolve(label), reject }));
  };
  return { build, pending, count: () => n };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const MAX_AGE = 15 * 60_000;

describe("Refresher", () => {
  it("builds once at start and does not rebuild while fresh", async () => {
    const b = builds();
    let now = 0;
    const r = new Refresher(b.build, MAX_AGE, () => now);
    b.pending[0]!.resolve("");
    await expect(r.current()).resolves.toBe("build 1");
    now = MAX_AGE - 1;
    r.refreshIfStale();
    expect(b.count()).toBe(1);
  });

  it("rebuilds a stale value in the background and keeps serving the old one until it is ready", async () => {
    const b = builds();
    let now = 0;
    const r = new Refresher(b.build, MAX_AGE, () => now);
    b.pending[0]!.resolve("");
    await r.current();
    now = MAX_AGE + 1;

    r.refreshIfStale();
    r.refreshIfStale(); // A second open while the rebuild runs starts nothing new.
    expect(b.count()).toBe(2);
    await expect(r.current()).resolves.toBe("build 1");

    b.pending[1]!.resolve("");
    await settle();
    await expect(r.current()).resolves.toBe("build 2");
  });

  it("keeps the old value when a background rebuild fails, and tries again next time", async () => {
    const b = builds();
    let now = 0;
    const failures: unknown[] = [];
    const r = new Refresher(b.build, MAX_AGE, () => now, (err) => failures.push(err));
    b.pending[0]!.resolve("");
    await r.current();
    now = MAX_AGE + 1;

    r.refreshIfStale();
    b.pending[1]!.reject(new Error("disk gone"));
    await settle();
    await expect(r.current()).resolves.toBe("build 1");
    expect(failures).toHaveLength(1);

    r.refreshIfStale();
    expect(b.count()).toBe(3);
  });

  it("rebuilds right away when asked, and later reads wait for that build", async () => {
    const b = builds();
    const r = new Refresher(b.build, MAX_AGE, () => 0);
    b.pending[0]!.resolve("");
    await r.current();

    r.refreshNow();
    const next = r.current();
    b.pending[1]!.resolve("");
    await expect(next).resolves.toBe("build 2");
  });

  it("does not let a background build that started earlier replace a rebuild asked for later", async () => {
    const b = builds();
    let now = 0;
    const r = new Refresher(b.build, MAX_AGE, () => now);
    b.pending[0]!.resolve("");
    await r.current();
    now = MAX_AGE + 1;

    r.refreshIfStale(); // build 2, with the old settings
    r.refreshNow(); // build 3, after the user edited settings
    b.pending[2]!.resolve("");
    b.pending[1]!.resolve("");
    await settle();
    await expect(r.current()).resolves.toBe("build 3");
  });
});
