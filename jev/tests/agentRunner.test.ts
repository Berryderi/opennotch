import { describe, expect, it } from "vitest";
import { agentSlots, appSlots, composeRunner, NOT_IN_APP, readSlot } from "../src/control/agentRunner";
import { READ_TOOL_NAMES, type ToolRunner } from "../src/core/agent/readTools";

const echo = (label: string, seen: string[]): ToolRunner => async (name) => {
  seen.push(`${label}:${name}`);
  return { ok: true, text: `${label} ran ${name}` };
};

describe("composeRunner: one runner over the read, undoable and permanent slots", () => {
  it("sends each tool to its slot", async () => {
    const seen: string[] = [];
    const { run } = composeRunner({
      read: readSlot(echo("read", seen)),
      undoable: { tools: ["open"], run: echo("undoable", seen) },
      permanent: { tools: ["close_window"], run: echo("permanent", seen) },
    });
    await run("system_info", { topic: "disk" });
    await run("open", { what: "x" });
    await run("close_window", { window: "x" });
    expect(seen).toEqual(["read:system_info", "undoable:open", "permanent:close_window"]);
  });

  it("a tool without a runner answers 'that tool is not in the app yet'", async () => {
    const { run } = composeRunner({ read: readSlot(echo("read", [])) });
    expect(NOT_IN_APP).toBe("that tool is not in the app yet");
    expect(await run("open", { what: "x" })).toEqual({ ok: false, reason: NOT_IN_APP });
    expect(await run("delete_to_recycle_bin", { path: "C:\\x" })).toEqual({ ok: false, reason: NOT_IN_APP });
    expect(await run("format_disk", {})).toEqual({ ok: false, reason: "there is no tool with that name." });
  });

  it("lists, in one place, the tools that have a runner, and answer", () => {
    expect(composeRunner({}).offered).toEqual(["answer"]);
    const { offered } = composeRunner({ read: readSlot(echo("read", [])), undoable: { tools: ["open", "type_text"], run: echo("u", []) } });
    expect(offered).toEqual([...READ_TOOL_NAMES, "open", "type_text", "answer"]);
  });

  it("refuses a slot that claims a tool of another risk class, so a permanent tool can't hide in the undoable slot", () => {
    expect(() => composeRunner({ undoable: { tools: ["delete_to_recycle_bin"], run: echo("u", []) } })).toThrow(/permanent/);
    expect(() => composeRunner({ read: { tools: ["open"], run: echo("r", []) } })).toThrow(/undoable/);
    expect(() => composeRunner({ permanent: { tools: ["nope"], run: echo("p", []) } })).toThrow(/unknown/);
    expect(() => composeRunner({ read: { tools: ["answer"], run: echo("r", []) } })).toThrow(/answer/);
  });

  it("a slot that throws is a fixed failure: its error text may hold what was read", async () => {
    const { run } = composeRunner({ read: { tools: ["read_file"], run: async () => Promise.reject(new Error("C:\\secret\\diary.txt says hi")) } });
    expect(await run("read_file", { path: "x" })).toEqual({ ok: false, reason: "that tool failed." });
  });
});

describe("agentSlots: run_command only with the voiceAgentCommands setting", () => {
  const slots = () => ({
    read: readSlot(echo("read", [])),
    permanent: { tools: ["close_window", "run_command"], run: echo("permanent", []) },
  });

  it("leaves run_command out of the offered tools when commands are off, so the model never sees it", async () => {
    const { offered, run } = composeRunner(agentSlots(slots(), { commands: false }));
    expect(offered).not.toContain("run_command");
    expect(offered).toContain("close_window");
    expect(await run("run_command", { command: "Get-Date", why: "x" })).toEqual({ ok: false, reason: NOT_IN_APP });
  });

  it("offers it when commands are on", () => {
    expect(composeRunner(agentSlots(slots(), { commands: true })).offered).toContain("run_command");
  });

  it("drops a permanent slot that held only run_command", () => {
    const only = { permanent: { tools: ["run_command"], run: echo("permanent", []) } };
    expect(agentSlots(only, { commands: false })).toEqual({});
  });
});

describe("appSlots: the app's runners in their slots (main.ts)", () => {
  const parts = (seen: string[], commands: boolean) => {
    let fresh = 0;
    const handed: unknown[] = [];
    const act = Object.assign(echo("act", seen), { listed: () => {}, newRequest: () => void fresh++, confirmedWindow: (call: unknown, win: unknown) => void handed.push([call, win]) });
    const perm = Object.assign(echo("perm", seen), { windowToClose: (call: unknown, win: unknown) => void handed.push(["close", call, win]) });
    return { slots: appSlots({ read: echo("read", seen), act, perm, more: echo("more", seen), commands }), fresh: () => fresh, handed };
  };

  it("sends list_folder to the act runner, the other reads to the read runner, and the act and perm tools to theirs", async () => {
    const seen: string[] = [];
    const { run, offered } = composeRunner(parts(seen, false).slots);
    await run("list_folder", { folder: "downloads" });
    await run("find_files", { query: "x" });
    await run("make_folder", { name: "x", place: "desktop" });
    await run("press_keys", { keys: "enter" });
    await run("close_window", { window: "x" });
    await run("search_web", { query: "x" });
    expect(seen).toEqual(["act:list_folder", "read:find_files", "act:make_folder", "act:press_keys", "perm:close_window", "more:search_web"]);
    for (const t of [...READ_TOOL_NAMES, "list_folder", "open", "click", "type_text", "set_volume", "make_folder", "close_window", "delete_to_recycle_bin", "move_file"]) expect(offered, t).toContain(t);
  });

  it("offers run_command only with commands on", () => {
    expect(composeRunner(parts([], false).slots).offered).not.toContain("run_command");
    expect(composeRunner(parts([], true).slots).offered).toContain("run_command");
  });

  it("passes the act runner's newRequest through for the driver to call at each request", () => {
    const p = parts([], false);
    p.slots.newRequest?.();
    expect(p.fresh()).toBe(1);
  });

  it("passes the driver's confirmed window through to the act runner (follow-up 4.3)", () => {
    const p = parts([], false);
    const enter = { name: "press_keys", args: { keys: "enter" } };
    p.slots.confirmedWindow?.(enter, { hwnd: 7, title: "#general - Discord" });
    expect(p.handed).toEqual([[enter, { hwnd: 7, title: "#general - Discord" }]]);
  });

  it("passes the driver's shown window for close_window through to the permanent runner (follow-up 5.3)", () => {
    const p = parts([], false);
    const close = { name: "close_window", args: { window: "spotify" } };
    p.slots.windowToClose?.(close, { hwnd: 21, title: "Spotify Premium" });
    expect(p.handed).toEqual([["close", close, { hwnd: 21, title: "Spotify Premium" }]]);
  });
});
