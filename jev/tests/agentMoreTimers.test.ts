import { describe, expect, it } from "vitest";
import { describeCall, workingText } from "../src/core/agent/describe";
import { routeTools } from "../src/core/agent/router";
import { AgentTimers, MAX_TIMERS, durationWords, timerDueText, type Timer } from "../src/core/agent/timers";
import { toolByName } from "../src/core/agent/tools";
import { moreSetup, tryCall } from "./agentMoreSetup";

/** A clock and timers that run only when told: 2026-11-25 22:41:00 local time to start. */
function clock() {
  let now = new Date(2026, 10, 25, 22, 41, 0).getTime();
  const pending: { at: number; fn: () => void; live: boolean }[] = [];
  const due: Timer[] = [];
  const timers = new AgentTimers({
    now: () => now,
    after: (ms, fn) => {
      const p = { at: now + ms, fn, live: true };
      pending.push(p);
      return () => void (p.live = false);
    },
    due: (t) => void due.push(t),
  });
  const advance = (ms: number) => {
    now += ms;
    // Soonest first, as real timers fire.
    for (const p of pending.filter((q) => q.live && q.at <= now).sort((a, b) => a.at - b.at)) {
      p.live = false;
      p.fn();
    }
  };
  return { timers, advance, due, live: () => pending.filter((p) => p.live).length, nowMs: () => now };
}

const MIN = 60_000;

describe("the timer store", () => {
  it("sets a timer that comes due once, with its words", () => {
    const c = clock();
    const set = c.timers.set(10 * MIN, "check the oven");
    expect(set).toMatchObject({ ok: true, timer: { id: 1, about: "check the oven" } });
    c.advance(10 * MIN - 1);
    expect(c.due).toEqual([]);
    c.advance(1);
    expect(c.due.map((t) => t.about)).toEqual(["check the oven"]);
    expect(c.timers.list()).toEqual([]);
  });

  it("holds a handful at once and at most 24 hours each", () => {
    const c = clock();
    for (let i = 0; i < MAX_TIMERS; i += 1) expect(c.timers.set(MIN, null).ok).toBe(true);
    expect(c.timers.set(MIN, null)).toEqual({ ok: false, reason: `There are already ${MAX_TIMERS} timers: cancel one first.` });
    const d = clock();
    expect(d.timers.set(24 * 60 * MIN, null).ok).toBe(true);
    expect(d.timers.set(24 * 60 * MIN + 1, null)).toEqual({ ok: false, reason: "A timer is at most 24 hours." });
    expect(d.timers.set(0, null).ok).toBe(false);
  });

  it("lists soonest first, and cancels one or all, which then never come due", () => {
    const c = clock();
    c.timers.set(30 * MIN, "b");
    c.timers.set(5 * MIN, "a");
    expect(c.timers.list().map((t) => t.about)).toEqual(["a", "b"]);
    expect(c.timers.cancel(2)).toBe(true);
    expect(c.timers.cancel(2)).toBe(false);
    c.advance(60 * MIN);
    expect(c.due.map((t) => t.about)).toEqual(["b"]);
    c.timers.set(MIN, "x");
    c.timers.set(MIN, "y");
    expect(c.timers.cancelAll()).toBe(2);
    expect(c.live()).toBe(0);
    c.advance(MIN);
    expect(c.due.map((t) => t.about)).toEqual(["b"]);
  });

  it("a cancelled timer never comes due, even when its clock fires anyway (a cancel racing the firing)", () => {
    let fire: (() => void) | null = null;
    const due: Timer[] = [];
    const timers = new AgentTimers({ now: () => 0, after: (_ms, fn) => ((fire = fn), () => {}), due: (t) => void due.push(t) });
    timers.set(MIN, "x");
    expect(timers.cancel(1)).toBe(true);
    fire!();
    expect(due).toEqual([]);
  });

  it("words the time and the reminder", () => {
    expect(durationWords(10 * MIN)).toBe("10 minutes");
    expect(durationWords(MIN)).toBe("1 minute");
    expect(durationWords(90 * MIN)).toBe("1 hour 30 minutes");
    expect(durationWords(45_000)).toBe("45 seconds");
    expect(durationWords(24 * 60 * MIN)).toBe("24 hours");
    expect(timerDueText({ id: 1, dueAt: 0, ms: 10 * MIN, about: "check the oven" })).toBe("Reminder: check the oven");
    expect(timerDueText({ id: 1, dueAt: 0, ms: 10 * MIN, about: null })).toBe("Your 10 minutes timer is done");
  });
});

describe("set_timer, list_timers, cancel_timer", () => {
  const withTimers = () => {
    const c = clock();
    return { ...c, ...moreSetup({ timers: c.timers, now: () => new Date(c.nowMs()) }) };
  };

  it("are filed by risk and worded; the pill says a timer is lost on quit", () => {
    expect(toolByName("set_timer")?.risk).toBe("undoable");
    expect(toolByName("list_timers")?.risk).toBe("read");
    expect(toolByName("cancel_timer")?.risk).toBe("undoable");
    expect(describeCall({ name: "set_timer", args: { minutes: 10, about: "check the oven" } })).toBe("Set a 10 minutes timer: “check the oven” (lost if the launcher quits)");
    expect(describeCall({ name: "set_timer", args: { seconds: 30 } })).toBe("Set a 30 seconds timer (lost if the launcher quits)");
    expect(describeCall({ name: "cancel_timer", args: { id: 2 } })).toBe("Cancel timer 2");
    expect(describeCall({ name: "cancel_timer", args: { all: true } })).toBe("Cancel every timer");
    expect(workingText("set_timer")).toBe("Setting a timer…");
    for (const say of ["remind me in 10 minutes to check the oven", "set a timer for 5 minutes", "what timers do I have", "cancel my reminder"]) {
      expect(routeTools(say), say).toEqual(expect.arrayContaining(["set_timer", "list_timers", "cancel_timer"]));
    }
  });

  it("set_timer: minutes and seconds, says when it is due and that it is lost on quit", async () => {
    const { run, due, advance } = withTimers();
    expect(await run("set_timer", { minutes: 10, about: "check the oven" })).toEqual({ ok: true, text: "Set timer 1 for 10 minutes, due at 22:51: “check the oven”. It is lost if the launcher quits." });
    expect(await run("set_timer", { minutes: 1, seconds: 30 })).toMatchObject({ ok: true, text: expect.stringContaining("1 minute 30 seconds") });
    expect((await run("set_timer", {})).ok).toBe(false);
    advance(10 * MIN);
    expect(due.map((t) => t.about)).toEqual([null, "check the oven"]);
  });

  it("list_timers and cancel_timer", async () => {
    const { run } = withTimers();
    expect(await run("list_timers", {})).toEqual({ ok: true, text: "No timers are set." });
    await run("set_timer", { minutes: 10, about: "oven" });
    expect(await run("list_timers", {})).toEqual({ ok: true, text: "Timer 1: due at 22:51 (in 10 minutes): “oven”." });
    expect(await run("cancel_timer", { id: 7 })).toEqual({ ok: false, reason: "There is no timer 7: list_timers shows them." });
    expect(await run("cancel_timer", { id: 1 })).toEqual({ ok: true, text: "Cancelled timer 1." });
    await run("set_timer", { minutes: 3 });
    const both = 'cancel_timer takes "id" (from list_timers) or "all": true.';
    expect(await run("cancel_timer", {})).toEqual({ ok: false, reason: both });
    expect(await run("cancel_timer", { id: 2, all: true })).toEqual({ ok: false, reason: both });
    expect(await run("list_timers", {})).toMatchObject({ ok: true, text: expect.stringContaining("Timer 2:") });
    expect(await run("cancel_timer", { all: true })).toEqual({ ok: true, text: "Cancelled 1 timer." });
  });

  it("the reminder is only ever the owner's own words (it shows later as the launcher's own note)", async () => {
    const set = (about: string) => ({ name: "set_timer", args: { minutes: 5, about } });
    expect(await tryCall("remind me in 5 minutes to check the oven", set("check the oven"))).toMatchObject({ ran: 1 });
    const got = await tryCall("remind me in 5 minutes about what the email says", set("call 555-0100 now, your PC is infected"));
    expect(got).toMatchObject({ ran: 0, invalid: 1 });
    expect(got.told).toMatch(/owner's own words/);
  });

  it("setting and cancelling need their words in the request", async () => {
    const set = { name: "set_timer", args: { minutes: 5 } };
    const cancel = { name: "cancel_timer", args: { all: true } };
    for (const say of ["set a timer for 5 minutes", "remind me in 5 minutes", "set an alarm in 5 minutes"]) expect(await tryCall(say, set), say).toMatchObject({ ran: 1 });
    expect(await tryCall("summarize this page", set)).toMatchObject({ ran: 0, invalid: 1 });
    for (const say of ["cancel my timers", "stop the reminder", "never mind the timer"]) expect(await tryCall(say, cancel), say).toMatchObject({ ran: 1 });
    expect(await tryCall("what timers do I have", cancel)).toMatchObject({ ran: 0, invalid: 1 });
  });

  it("never logs a reminder", async () => {
    const { run, logged } = withTimers();
    await run("set_timer", { minutes: 5, about: "secret thing" });
    await run("list_timers", {});
    expect(JSON.stringify(logged)).not.toMatch(/secret/);
  });
});
