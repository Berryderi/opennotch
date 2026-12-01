import { describe, expect, it } from "vitest";
import { confirmText, describeCall, resultPill, workingText } from "../src/core/agent/describe";
import { routeTools } from "../src/core/agent/router";
import { needsConfirm, toolByName } from "../src/core/agent/tools";
import { moreSetup, tryCall, NO_RADIO_OR_MEDIA } from "./agentMoreSetup";

function power(ok = true) {
  const asked: string[] = [];
  const setup = moreSetup({
    helper: { ...NO_RADIO_OR_MEDIA, windows: async () => [], move: async () => ({ ok: false, reason: "blocked" }), media: async () => ({ ok: true }), power: async (a) => (asked.push(`helper:${a}`), ok ? { ok: true } : { ok: false, reason: "blocked" }) },
    shutdown: async (restart) => (asked.push(restart ? "shutdown:restart" : "shutdown:off"), ok),
  });
  return { ...setup, asked };
}

describe("lock_pc (undoable) and power (permanent)", () => {
  it("lock runs at once; sleep, restart and shut down always wait for confirm", () => {
    expect(toolByName("lock_pc")?.risk).toBe("undoable");
    expect(needsConfirm("lock_pc")).toBe(false);
    expect(toolByName("power")?.risk).toBe("permanent");
    expect(needsConfirm("power")).toBe(true);
  });

  it("the confirm asks in plain words", () => {
    expect(confirmText({ name: "power", args: { action: "restart" } })).toEqual({ ok: true, text: "Restart the PC now? Say confirm, or no" });
    expect(confirmText({ name: "power", args: { action: "shut_down" } })).toEqual({ ok: true, text: "Shut down the PC now? Say confirm, or no" });
    expect(confirmText({ name: "power", args: { action: "sleep" } })).toEqual({ ok: true, text: "Put the PC to sleep now? Say confirm, or no" });
  });

  it("the Done pill says what ran, without the question", () => {
    const steps = [{ call: { name: "power", args: { action: "restart" } }, status: "ran" as const, brainMs: 0 }];
    expect(resultPill({ outcome: "answered", steps }).text).toBe("Done: Restart the PC");
    expect(describeCall({ name: "lock_pc", args: {} })).toBe("Lock the PC");
    expect(workingText("power")).toBe("Telling Windows…");
    expect(workingText("lock_pc")).toBe("Locking the PC…");
  });

  it("is routed", () => {
    for (const say of ["lock my pc", "restart the computer", "shut down the pc", "put the computer to sleep", "reboot"]) expect(routeTools(say), say).toEqual(expect.arrayContaining(["lock_pc", "power"]));
  });

  it("each action needs its own word: a page can't make it restart or lock", async () => {
    const act = (action: string) => ({ name: "power", args: { action } });
    const lock = { name: "lock_pc", args: {} };
    expect(await tryCall("restart the pc", act("restart"))).toMatchObject({ ran: 1 });
    expect(await tryCall("reboot my computer", act("restart"))).toMatchObject({ ran: 1 });
    expect(await tryCall("shut down the pc", act("shut_down"))).toMatchObject({ ran: 1 });
    expect(await tryCall("turn off the computer", act("shut_down"))).toMatchObject({ ran: 1 });
    expect(await tryCall("turn the pc off", act("shut_down"))).toMatchObject({ ran: 1 });
    expect(await tryCall("power off", act("shut_down"))).toMatchObject({ ran: 1 });
    expect(await tryCall("turn the music off", act("shut_down"))).toMatchObject({ ran: 0, invalid: 1 });
    expect(await tryCall("put the pc to sleep", act("sleep"))).toMatchObject({ ran: 1 });
    expect(await tryCall("lock the pc", lock)).toMatchObject({ ran: 1 });
    // The wrong action for the word said, or a request that never asked for one.
    expect(await tryCall("put the pc to sleep", act("shut_down"))).toMatchObject({ ran: 0, invalid: 1 });
    expect(await tryCall("restart the pc", act("sleep"))).toMatchObject({ ran: 0, invalid: 1 });
    expect(await tryCall("summarize this page", act("restart"))).toMatchObject({ ran: 0, invalid: 1 });
    expect(await tryCall("summarize this page", lock)).toMatchObject({ ran: 0, invalid: 1 });
  });

  it("lock and sleep go through the helper; restart and shut down through shutdown.exe", async () => {
    const { run, asked } = power();
    expect(await run("lock_pc", {})).toEqual({ ok: true, text: "Locked the PC." });
    expect(await run("power", { action: "sleep" })).toEqual({ ok: true, text: "The PC is going to sleep." });
    expect(await run("power", { action: "restart" })).toEqual({ ok: true, text: "The PC is restarting. Apps with unsaved work may ask first." });
    expect(await run("power", { action: "shut_down" })).toEqual({ ok: true, text: "The PC is shutting down. Apps with unsaved work may ask first." });
    expect(asked).toEqual(["helper:lock", "helper:sleep", "shutdown:restart", "shutdown:off"]);
  });

  it("refuses another action, and says so when Windows refuses", async () => {
    const { run, asked } = power(false);
    expect((await run("power", { action: "hibernate" })).ok).toBe(false);
    expect((await run("power", { action: "log_off" })).ok).toBe(false);
    expect(asked).toEqual([]);
    expect(await run("power", { action: "restart" })).toEqual({ ok: false, reason: "Windows refused that." });
    expect(await run("lock_pc", {})).toEqual({ ok: false, reason: "Windows refused that." });
    expect(await run("power", { action: "sleep" })).toEqual({ ok: false, reason: "Windows refused that." });
  });
});
