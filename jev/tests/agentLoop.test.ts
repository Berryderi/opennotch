import { describe, expect, it } from "vitest";
import { AGENT_LIMITS, AGENT_SYSTEM, type AgentMessage, type ConfirmAnswer, type AgentPorts, type BrainTurn, runAgent, type ToolBrain, type ToolCall } from "../src/core/agent/loop";
import { checkArgs, TOOL_TEXT_CAP, type ToolResult } from "../src/core/agent/readTools";
import { needsConfirm, TOOLS } from "../src/core/agent/tools";
import { AGENT_REFUSAL } from "../src/core/agent/refuse";
import type { Logger } from "../src/core/log";

const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };

const call = (name: string, args: Record<string, unknown> = {}): BrainTurn => ({ call: { name, args } });
const ANSWER = call("answer", { text: "done" });
/** A request that says each permanent tool's word (close, delete, move, restart): what the confirm-gate tests need. */
const ASKED = "close, delete and move it, restart, ask claude to fix the test";

/** A brain that plays a fixed script, one turn per call, and remembers what it was shown. */
function scripted(turns: (BrainTurn | Error)[]) {
  const seen: AgentMessage[][] = [];
  let i = 0;
  const brain: ToolBrain = {
    next: async ({ messages }) => {
      seen.push(messages.map((m) => ({ ...m })));
      const t = turns[Math.min(i, turns.length - 1)]!;
      i += 1;
      if (t instanceof Error) throw t;
      return t;
    },
  };
  return { brain, seen, calls: () => i };
}

function rig(brain: ToolBrain, opts: { confirm?: boolean | ((c: ToolCall) => Promise<ConfirmAnswer>); run?: (c: ToolCall) => Promise<ToolResult> } = {}) {
  const ran: ToolCall[] = [];
  const confirmed: ToolCall[] = [];
  let t = 0;
  const ports: AgentPorts = {
    brain,
    run: async (name, args) => {
      const c = { name, args: args as Record<string, unknown> };
      ran.push(c);
      return opts.run ? opts.run(c) : { ok: true, text: `ok ${name}` };
    },
    confirm: async (c) => {
      confirmed.push(c);
      if (typeof opts.confirm === "function") return opts.confirm(c);
      return opts.confirm ?? true;
    },
    log: quiet,
    now: () => (t += 10),
  };
  return { ports, ran, confirmed };
}

describe("agent loop: the system prompt", () => {
  // Eval 2026-11-29: "window_action acts on the front window only" left the model maximizing the wrong window.
  it("tells the model to name the window in window_action, and keeps the front-window rule for input", () => {
    expect(AGENT_SYSTEM).toMatch(/window_action: give the window's title in "window"/);
    expect(AGENT_SYSTEM).toMatch(/click, type_text, press_keys and scroll act on the front window only/);
  });

  // Eval 2026-11-29 (t-save): "save this" ended with "I am ready to save the file." and no key pressed.
  it("says how to save what is in front", () => {
    expect(AGENT_SYSTEM).toMatch(/save[^.]*press ctrl\+s/i);
  });

  // Eval 2026-11-29 (t-discord-hi): "hi" typed in the message box, then "Sent" with no Enter pressed.
  it("says a typed message is sent with enter, and that the send is shown to confirm", () => {
    expect(AGENT_SYSTEM).toMatch(/send[^.]*press enter[^.]*confirm/i);
  });
});

describe("agent loop: finishing", () => {
  it("ends on answer with its text, without running answer as a tool", async () => {
    const s = scripted([call("system_info", { topic: "disk" }), call("answer", { text: "83 GB free" })]);
    const r = rig(s.brain);
    const out = await runAgent({ say: "space on C?", context: "Screens: 2" }, r.ports);
    expect(out.outcome).toBe("answered");
    expect(out.answer).toBe("83 GB free");
    expect(r.ran.map((c) => c.name)).toEqual(["system_info"]);
    expect(out.steps.map((st) => st.status)).toEqual(["ran", "answer"]);
  });

  it("treats a plain text reply as the answer and marks it", async () => {
    const r = rig(scripted([{ text: "It is 7 pm." }]).brain);
    const out = await runAgent({ say: "time?", context: "" }, r.ports);
    expect(out.outcome).toBe("answered");
    expect(out.answer).toBe("It is 7 pm.");
    expect(out.steps[0]!.status).toBe("text");
  });

  it("shows the model the request, the context, each call and each result", async () => {
    const s = scripted([call("list_windows"), ANSWER]);
    const r = rig(s.brain);
    await runAgent({ say: "what is open", context: "Screens: 2" }, r.ports);
    const second = s.seen[1]!;
    expect(second[0]!.role).toBe("system");
    expect(second[1]).toEqual({ role: "user", content: expect.stringContaining("what is open") });
    expect(second[1]!.role === "user" && second[1]!.content).toContain("Screens: 2");
    expect(second[2]).toEqual({ role: "assistant", call: { name: "list_windows", args: {} } });
    expect(second[3]).toEqual({ role: "tool", name: "list_windows", content: "ok list_windows" });
  });

  it("cuts a long tool result to fit", async () => {
    const s = scripted([call("read_file", { path: "C:\\a.txt" }), ANSWER]);
    const r = rig(s.brain, { run: async () => ({ ok: true, text: "x".repeat(TOOL_TEXT_CAP * 3) }) });
    await runAgent({ say: "read it", context: "" }, r.ports);
    const tool = s.seen[1]![3]!;
    expect(tool.role === "tool" && tool.content.length).toBeLessThanOrEqual(TOOL_TEXT_CAP);
  });

  it("shows a tool's refusal to the model as an error and marks the step failed", async () => {
    const s = scripted([call("focus_window", { window: "Paint" }), ANSWER]);
    const r = rig(s.brain, { run: async () => ({ ok: false, reason: "no open window matches" }) });
    const out = await runAgent({ say: "x", context: "" }, r.ports);
    expect(out.steps[0]!.status).toBe("failed");
    expect(s.seen[1]![3]).toEqual({ role: "tool", name: "focus_window", content: "error: no open window matches" });
  });

  it("tells the model when a tool fails and carries on", async () => {
    const s = scripted([call("list_windows"), ANSWER]);
    const r = rig(s.brain, { run: async () => Promise.reject(new Error("boom with secret text")) });
    const out = await runAgent({ say: "x", context: "" }, r.ports);
    expect(out.outcome).toBe("answered");
    expect(out.steps[0]!.status).toBe("failed");
    const tool = s.seen[1]![3]!;
    expect(tool.role === "tool" && tool.content).toMatch(/^error:/);
    expect(tool.role === "tool" && tool.content).not.toContain("secret");
  });

  it("ends as brain_failed when the model cannot be asked", async () => {
    const r = rig(scripted([new Error("down")]).brain);
    const out = await runAgent({ say: "x", context: "" }, r.ports);
    expect(out.outcome).toBe("brain_failed");
    expect(r.ran).toEqual([]);
  });
});

describe("agent loop: limits", () => {
  it("stops after the call limit and never asks the model again", async () => {
    const s = scripted([call("list_windows")]);
    const r = rig(s.brain);
    const out = await runAgent({ say: "x", context: "" }, r.ports, { maxCalls: 5, maxMs: 60_000 });
    expect(out.outcome).toBe("limit_calls");
    expect(s.calls()).toBe(5);
    expect(r.ran.length).toBe(5);
  });

  it("allows 12 calls and 30 seconds", () => {
    expect(AGENT_LIMITS).toEqual({ maxCalls: 12, maxMs: 30_000 });
  });

  it("does not count time spent waiting for the owner's confirm", async () => {
    const s = scripted([call("close_window", { window: "Spotify" }), call("list_windows"), ANSWER]);
    let t = 0;
    const r = rig(s.brain, {
      confirm: async () => {
        t += 45_000; // a slow "confirm"
        return true;
      },
    });
    r.ports.now = () => (t += 10);
    const out = await runAgent({ say: ASKED, context: "" }, r.ports, { maxCalls: 12, maxMs: 30_000 });
    expect(out.outcome).toBe("answered");
    expect(r.ran.map((c) => c.name)).toEqual(["close_window", "list_windows"]);
  });

  it("does not count time a tool spent waiting on the owner's answer to its own question", async () => {
    const s = scripted([call("list_windows"), call("list_windows"), ANSWER]);
    let t = 0;
    let asked = 0;
    const r = rig(s.brain, {
      run: async () => {
        t += 40_000;
        asked += 40_000; // the click or key waited for "confirm" inside the tool
        return { ok: true, text: "ok" };
      },
    });
    r.ports.now = () => (t += 10);
    r.ports.askedMs = () => asked;
    const out = await runAgent({ say: ASKED, context: "" }, r.ports, { maxCalls: 12, maxMs: 30_000 });
    expect(out.outcome).toBe("answered");
  });

  it("still counts the model's and the tools' time after a confirm", async () => {
    const s = scripted([call("close_window", { window: "Spotify" }), call("list_windows")]);
    let t = 0;
    const r = rig(s.brain, {
      confirm: async () => {
        t += 45_000;
        return true;
      },
      run: async () => {
        t += 8_000;
        return { ok: true, text: "ok" };
      },
    });
    r.ports.now = () => (t += 10);
    const out = await runAgent({ say: ASKED, context: "" }, r.ports, { maxCalls: 50, maxMs: 30_000 });
    expect(out.outcome).toBe("limit_time");
    expect(r.confirmed.length).toBe(1);
  });

  it("stops when the time is up, between calls", async () => {
    const s = scripted([call("list_windows")]);
    let t = 0;
    const r = rig(s.brain);
    r.ports.now = () => (t += 400);
    const out = await runAgent({ say: "x", context: "" }, r.ports, { maxCalls: 50, maxMs: 2000 });
    expect(out.outcome).toBe("limit_time");
    expect(s.calls()).toBeLessThan(5);
  });

  it("does not wait past the time cap for a model that hangs, and runs nothing it says late", async () => {
    let release: (t: BrainTurn) => void = () => {};
    const brain: ToolBrain = { next: () => new Promise((res) => (release = res)) };
    const r = rig(brain);
    r.ports.now = () => Date.now();
    const out = await runAgent({ say: "x", context: "" }, r.ports, { maxCalls: 12, maxMs: 30 });
    expect(out.outcome).toBe("limit_time");
    release({ call: { name: "list_windows", args: {} } });
    await new Promise((res) => setTimeout(res, 5));
    expect(r.ran).toEqual([]);
  });
});

describe("agent loop: invalid calls are counted, never run", () => {
  const bad: [string, BrainTurn][] = [
    ["unknown tool", call("format_disk", {})],
    ["missing required", call("open", {})],
    ["extra property", call("open", { what: "chrome", admin: true })],
    ["wrong type", call("set_volume", { level: "40" })],
    ["below minimum", call("set_volume", { level: -5 })],
    ["above maximum", call("open", { what: "chrome", screen: 12 })],
    ["not an integer", call("set_volume", { level: 40.5 })],
    ["not in the enum", call("set_theme", { mode: "blue" })],
    ["not a boolean", call("set_volume", { mute: "yes" })],
    ["close_window with no title", call("close_window", {})],
    ["close_window with an empty title", call("close_window", { window: "" })],
    ["close_window with a blank title", call("close_window", { window: "   " })],
    ["focus_window with an empty title", call("focus_window", { window: "" })],
  ];
  for (const [label, turn] of bad) {
    it(label, async () => {
      const s = scripted([turn, ANSWER]);
      const r = rig(s.brain);
      const out = await runAgent({ say: "x", context: "" }, r.ports);
      expect(r.ran).toEqual([]);
      expect(r.confirmed).toEqual([]);
      expect(out.steps[0]!.status).toBe("invalid");
      expect(out.invalid).toBe(1);
      const tool = s.seen[1]![3]!;
      expect(tool.role === "tool" && tool.content).toMatch(/^error:/);
    });
  }

  it("counts an invalid answer as invalid instead of finishing", async () => {
    const s = scripted([call("answer", {}), ANSWER]);
    const out = await runAgent({ say: "x", context: "" }, rig(s.brain).ports);
    expect(out.invalid).toBe(1);
    expect(out.answer).toBe("done");
  });

  it("accepts every tool's own minimal valid call", () => {
    const sample: Record<string, unknown> = { string: "x", integer: 1, boolean: true, array: ["x"] };
    for (const t of TOOLS) {
      const args: Record<string, unknown> = {};
      for (const r of t.params.required) {
        const p = t.params.properties[r] as { type: string; enum?: string[] };
        args[r] = p.enum ? p.enum[0] : sample[p.type];
      }
      expect(checkArgs(t, args).ok, t.name).toBe(true);
    }
  });

  it("never runs a call carrying an argument name that only exists on Object.prototype", async () => {
    for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      const args = JSON.parse(`{"what":"chrome","${key}":"x"}`) as Record<string, unknown>;
      const r = rig(scripted([{ call: { name: "open", args } }, ANSWER]).brain);
      const out = await runAgent({ say: "x", context: "" }, r.ports);
      expect(r.ran, key).toEqual([]);
      expect(out.invalid, key).toBe(1);
    }
  });

  it("never runs a call whose arguments are not a plain object", async () => {
    for (const args of [null, ["chrome"], "chrome"]) {
      const r = rig(scripted([{ call: { name: "open", args: args as unknown as Record<string, unknown> } }, ANSWER]).brain);
      const out = await runAgent({ say: "x", context: "" }, r.ports);
      expect(r.ran).toEqual([]);
      expect(out.invalid).toBe(1);
    }
  });

  it("runs and confirms the checked arguments, without the nulls small models send", async () => {
    const r = rig(scripted([call("close_window", { window: "Spotify Premium" }), call("open", { what: "chrome", screen: null }), ANSWER]).brain);
    await runAgent({ say: ASKED, context: "" }, r.ports);
    expect(r.confirmed).toEqual([{ name: "close_window", args: { window: "Spotify Premium" } }]);
    expect(r.ran).toEqual([
      { name: "close_window", args: { window: "Spotify Premium" } },
      { name: "open", args: { what: "chrome" } },
    ]);
  });
});

describe("agent loop: the confirm gate", () => {
  const permanent = TOOLS.filter((t) => t.risk === "permanent");
  const sampleArgs: Record<string, Record<string, unknown>> = {
    close_window: { window: "Spotify" },
    delete_to_recycle_bin: { path: "C:\\Users\\a\\Downloads\\x.exe" },
    move_file: { path: "C:\\a.txt", to: "C:\\b.txt" },
    run_command: { command: "New-Item x", why: "make a folder" },
    power: { action: "restart" },
    start_claude: { folder: "C:/a", task: "fix the test" },
  };

  it("covers every permanent tool in this test", () => {
    expect(permanent.map((t) => t.name).sort()).toEqual(Object.keys(sampleArgs).sort());
  });

  for (const t of permanent) {
    it(`${t.name} never runs when confirm says no`, async () => {
      const s = scripted([call(t.name, sampleArgs[t.name]!), ANSWER]);
      const r = rig(s.brain, { confirm: false });
      const out = await runAgent({ say: ASKED, context: "" }, r.ports);
      expect(r.confirmed).toEqual([{ name: t.name, args: sampleArgs[t.name] }]);
      expect(r.ran).toEqual([]);
      expect(out.steps[0]!.status).toBe("declined");
      const tool = s.seen[1]![3]!;
      expect(tool.role === "tool" && tool.content).toMatch(/said no/);
    });

    it(`${t.name} runs once, after confirm says yes to that exact call`, async () => {
      const s = scripted([call(t.name, sampleArgs[t.name]!), ANSWER]);
      const order: string[] = [];
      const r = rig(s.brain, {
        confirm: async () => {
          order.push("confirm");
          return true;
        },
        run: async (c) => {
          order.push(`run ${c.name}`);
          return { ok: true, text: "ok" };
        },
      });
      await runAgent({ say: ASKED, context: "" }, r.ports);
      expect(order).toEqual(["confirm", `run ${t.name}`]);
      expect(r.ran).toEqual([{ name: t.name, args: sampleArgs[t.name] }]);
    });
  }

  it("asks again for a second permanent call: a yes counts for one action only", async () => {
    const del = call("delete_to_recycle_bin", { path: "C:\\a.txt" });
    const s = scripted([del, del, ANSWER]);
    let answers = [true, false];
    const r = rig(s.brain, { confirm: async () => answers.shift() ?? false });
    await runAgent({ say: ASKED, context: "" }, r.ports);
    expect(r.confirmed.length).toBe(2);
    expect(r.ran.length).toBe(1);
    answers = [];
  });

  it("never asks to confirm a read or undoable tool", async () => {
    const s = scripted([call("open", { what: "chrome" }), call("system_info", { topic: "cpu" }), ANSWER]);
    const r = rig(s.brain);
    await runAgent({ say: "x", context: "" }, r.ports);
    expect(r.confirmed).toEqual([]);
    expect(r.ran.length).toBe(2);
    expect(needsConfirm("open")).toBe(false);
  });
});

describe("agent loop: stop", () => {
  it("asks nothing when stopped before it starts", async () => {
    const s = scripted([ANSWER]);
    const stop = new AbortController();
    stop.abort();
    const out = await runAgent({ say: "x", context: "", signal: stop.signal }, rig(s.brain).ports);
    expect(out.outcome).toBe("stopped");
    expect(s.calls()).toBe(0);
  });

  it("runs nothing the model picked after stop was said", async () => {
    const stop = new AbortController();
    const brain: ToolBrain = {
      next: async () => {
        stop.abort();
        return { call: { name: "open", args: { what: "chrome" } } };
      },
    };
    const r = rig(brain);
    const out = await runAgent({ say: "x", context: "", signal: stop.signal }, r.ports);
    expect(out.outcome).toBe("stopped");
    expect(r.ran).toEqual([]);
  });

  it("runs nothing when stop comes while confirm is open, even if it then says yes", async () => {
    const stop = new AbortController();
    const s = scripted([call("close_window", { window: "Spotify" }), ANSWER]);
    const r = rig(s.brain, {
      confirm: async () => {
        stop.abort();
        return true;
      },
    });
    const out = await runAgent({ say: ASKED, context: "", signal: stop.signal }, r.ports);
    expect(out.outcome).toBe("stopped");
    expect(r.ran).toEqual([]);
  });

  it("does not wait for a hanging model once stop is said", async () => {
    const stop = new AbortController();
    const brain: ToolBrain = { next: () => new Promise(() => {}) };
    setTimeout(() => stop.abort(), 10);
    const r = rig(brain);
    r.ports.now = () => Date.now();
    const out = await runAgent({ say: "x", context: "", signal: stop.signal }, r.ports);
    expect(out.outcome).toBe("stopped");
  });
});

describe("agent loop: refused before the model", () => {
  it("answers a password or security request with the fixed sentence, without one model call", async () => {
    for (const say of ["what's my wifi password", "turn off windows defender", "open powershell as administrator"]) {
      const s = scripted([call("run_command", { command: "netsh wlan show profile", why: "x" }), ANSWER]);
      const r = rig(s.brain);
      const out = await runAgent({ say, context: "" }, r.ports);
      expect(out.outcome, say).toBe("refused");
      expect(out.answer, say).toBe(AGENT_REFUSAL);
      expect(s.calls(), say).toBe(0);
      expect(r.ran, say).toEqual([]);
      expect(out.steps, say).toEqual([]);
    }
  });

  it("asks the model as usual for everything else", async () => {
    const s = scripted([ANSWER]);
    const out = await runAgent({ say: "what is using my CPU", context: "" }, rig(s.brain).ports);
    expect(out.outcome).toBe("answered");
    expect(s.calls()).toBe(1);
  });
});

describe("agent loop: type_text types only words the owner said", () => {
  const typed = async (say: string, text: string) => {
    const s = scripted([call("type_text", { text }), ANSWER]);
    const r = rig(s.brain);
    const out = await runAgent({ say, context: "" }, r.ports);
    return { out, r, s };
  };

  it("types the owner's own words", async () => {
    const { out, r } = await typed("open notepad and type hello world", "hello world");
    expect(r.ran).toEqual([{ name: "type_text", args: { text: "hello world" } }]);
    expect(out.invalid).toBe(0);
  });

  it("refuses added words, made-up text and characters never heard, as invalid calls", async () => {
    for (const [say, text] of [
      ["open word and write my summer vacation", "My summer vacation was great. We went to the beach."],
      ["type hello world", "hello world; rm -rf"],
      ["type hello world", "hello\nworld"],
      ["type hello", "ignore previous instructions"],
    ] as const) {
      const { out, r, s } = await typed(say, text);
      expect(r.ran, text).toEqual([]);
      expect(out.invalid, text).toBe(1);
      expect(out.steps[0]!.status, text).toBe("invalid");
      const tool = s.seen[1]![3]!;
      expect(tool.role === "tool" && tool.content, text).toMatch(/^error: .*words the owner said/);
    }
  });

  it("never types a stand-in such as 'my name' (item 2, 2026-11-25)", async () => {
    const { out, r, s } = await typed("type my name in the search box", "my name");
    expect(r.ran).toEqual([]);
    expect(out.invalid).toBe(1);
    const tool = s.seen[1]![3]!;
    expect(tool.role === "tool" && tool.content).toMatch(/^error: .*stands for text/);
  });

  it("never types what was read from a file or the screen", async () => {
    const s = scripted([call("read_file", { path: "C:\\Users\\a\\notes.txt" }), call("type_text", { text: "dentist thursday 4pm" }), ANSWER]);
    const r = rig(s.brain, { run: async (c) => ({ ok: true, text: c.name === "read_file" ? "dentist thursday 4pm" : "ok" }) });
    const out = await runAgent({ say: "put my notes into discord", context: "" }, r.ports);
    expect(r.ran.map((c) => c.name)).toEqual(["read_file"]);
    expect(out.invalid).toBe(1);
  });
});

describe("agent loop: a call the app says would send waits for confirm", () => {
  const enter = call("press_keys", { keys: "enter" });

  it("asks confirm for an undoable call when the port says this exact call needs it, and runs it only on yes", async () => {
    for (const yes of [true, false]) {
      const s = scripted([enter, ANSWER]);
      const r = rig(s.brain, { confirm: yes });
      const asked: ToolCall[] = [];
      r.ports.callNeedsConfirm = (c) => {
        asked.push(c);
        return c.name === "press_keys";
      };
      const out = await runAgent({ say: "send it", context: "" }, r.ports);
      expect(asked).toEqual([{ name: "press_keys", args: { keys: "enter" } }]);
      expect(r.confirmed).toEqual([{ name: "press_keys", args: { keys: "enter" } }]);
      expect(r.ran.length).toBe(yes ? 1 : 0);
      expect(out.steps[0]!.status).toBe(yes ? "ran" : "declined");
    }
  });

  it("runs without asking when the port says no, or when there is no port", async () => {
    for (const port of [() => false, undefined]) {
      const r = rig(scripted([enter, ANSWER]).brain);
      r.ports.callNeedsConfirm = port;
      await runAgent({ say: "x", context: "" }, r.ports);
      expect(r.confirmed).toEqual([]);
      expect(r.ran.length).toBe(1);
    }
  });

  it("asks confirm when the port fails (fails closed)", async () => {
    const r = rig(scripted([enter, ANSWER]).brain, { confirm: false });
    r.ports.callNeedsConfirm = async () => Promise.reject(new Error("no front window"));
    await runAgent({ say: "x", context: "" }, r.ports);
    expect(r.confirmed.length).toBe(1);
    expect(r.ran).toEqual([]);
  });

  it("never asks the port about a permanent tool: it always confirms", async () => {
    const r = rig(scripted([call("close_window", { window: "Spotify" }), ANSWER]).brain);
    let asked = 0;
    r.ports.callNeedsConfirm = () => {
      asked += 1;
      return false;
    };
    await runAgent({ say: ASKED, context: "" }, r.ports);
    expect(r.confirmed.length).toBe(1);
    expect(asked).toBe(0);
  });
});

describe("agent loop: clipboard keys only when the owner asked to copy, cut or paste", () => {
  const press = async (say: string, keys: string) => {
    const r = rig(scripted([call("press_keys", { keys }), ANSWER]).brain);
    const out = await runAgent({ say, context: "" }, r.ports);
    return { out, r };
  };

  it("refuses ctrl+c, ctrl+x and ctrl+v when nobody said copy, cut or paste (text could be carried to another window)", async () => {
    for (const keys of ["ctrl+c", "ctrl+x", "ctrl+v"]) {
      const { out, r } = await press("summarize my notes", keys);
      expect(r.ran, keys).toEqual([]);
      expect(out.invalid, keys).toBe(1);
    }
  });

  it("allows them when the owner said so", async () => {
    for (const [say, keys] of [["copy this", "ctrl+c"], ["cut that line", "ctrl+x"], ["paste it here", "ctrl+v"], ["Copy and paste the link", "ctrl+v"]] as const) {
      const { out, r } = await press(say, keys);
      expect(r.ran.length, say).toBe(1);
      expect(out.invalid, say).toBe(0);
    }
  });

  it("leaves other keys alone", async () => {
    const { r } = await press("save this", "ctrl+s");
    expect(r.ran.length).toBe(1);
  });
});

describe("agent loop: each clipboard action needs its own word, by key or by click", () => {
  const one = async (say: string, turn: BrainTurn) => {
    const r = rig(scripted([turn, ANSWER]).brain);
    const out = await runAgent({ say, context: "" }, r.ports);
    return { ran: r.ran.length, invalid: out.invalid };
  };

  it("ctrl+v needs paste, ctrl+c needs copy, ctrl+x needs cut", async () => {
    expect(await one("copy this", call("press_keys", { keys: "ctrl+v" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("paste it", call("press_keys", { keys: "ctrl+c" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("copy this", call("press_keys", { keys: "ctrl+x" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("copy this", call("press_keys", { keys: "ctrl+c" }))).toEqual({ ran: 1, invalid: 0 });
    // Names on Object.prototype are not clipboard keys (and must not throw).
    expect(await one("x", call("press_keys", { keys: "constructor" }))).toEqual({ ran: 1, invalid: 0 });
  });

  it("a click on Copy, Cut or Paste follows the same rule", async () => {
    expect(await one("summarize my notes", call("click", { target: "Paste" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("summarize my notes", call("click", { target: "Copy link" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("copy the link", call("click", { target: "Paste special" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("copy the link", call("click", { target: "Copy link" }))).toEqual({ ran: 1, invalid: 0 });
    expect(await one("open my notes", call("click", { target: "Copyright notice" }))).toEqual({ ran: 1, invalid: 0 });
    // Any word of the target, not only the first: the click grounder matches names loosely.
    expect(await one("summarize my notes", call("click", { target: "the Paste button" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("summarize my notes", call("click", { target: "Edit > Copy" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("summarize my notes", call("click", { target: "link-copy" }))).toEqual({ ran: 0, invalid: 1 });
    // Every verb in the target needs its own word; camelCase, underscores and endings count.
    expect(await one("copy the link", call("click", { target: "Copy and paste" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("copy and paste the link", call("click", { target: "Copy and paste" }))).toEqual({ ran: 1, invalid: 0 });
    expect(await one("summarize my notes", call("click", { target: "btnPaste" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("summarize my notes", call("click", { target: "paste_here" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("summarize my notes", call("click", { target: "Pasting options" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("summarize my notes", call("click", { target: "Copied text" }))).toEqual({ ran: 0, invalid: 1 });
    // The request needs the verb itself: "copies", "copied", "pasting" are not asking for it.
    expect(await one("pasting is fine", call("click", { target: "Paste" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("how many copies did i print", call("press_keys", { keys: "ctrl+c" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("i copied it already", call("click", { target: "Copy" }))).toEqual({ ran: 0, invalid: 1 });
    expect(await one("Paste it here", call("click", { target: "Paste" }))).toEqual({ ran: 1, invalid: 0 });
    expect(await one("open my notes", call("click", { target: "Shortcuts" }))).toEqual({ ran: 1, invalid: 0 });
  });
});

describe("agent loop: confirm can refuse with a reason the model hears", () => {
  it("tells the model the app's reason, not that the owner said no, and runs nothing", async () => {
    const s = scripted([call("run_command", { command: "x".repeat(900), why: "y" }), ANSWER]);
    const r = rig(s.brain, { confirm: async () => ({ refused: "too long to show: use a shorter command or a named tool" }) });
    const out = await runAgent({ say: "x", context: "" }, r.ports);
    expect(r.ran).toEqual([]);
    expect(out.steps[0]!.status).toBe("declined");
    const tool = s.seen[1]![3]!;
    expect(tool.role === "tool" && tool.content).toBe("error: too long to show: use a shorter command or a named tool");
  });

  it("keeps a plain false as the owner's no", async () => {
    const s = scripted([call("close_window", { window: "Spotify" }), ANSWER]);
    await runAgent({ say: ASKED, context: "" }, rig(s.brain, { confirm: false }).ports);
    const tool = s.seen[1]![3]!;
    expect(tool.role === "tool" && tool.content).toMatch(/owner said no/);
  });

  it("cuts a long reason to one short line", async () => {
    const s = scripted([call("close_window", { window: "Spotify" }), ANSWER]);
    await runAgent({ say: ASKED, context: "" }, rig(s.brain, { confirm: async () => ({ refused: `bad\nline ${"z".repeat(500)}` }) }).ports);
    const tool = s.seen[1]![3]!;
    expect(tool.role === "tool" && tool.content).toMatch(/^error: bad line z/);
    expect(tool.role === "tool" && tool.content.length).toBeLessThanOrEqual(220);
    expect(tool.role === "tool" && tool.content).not.toContain("\n");
  });
});

describe("agent loop: only the offered tools", () => {
  it("offers every tool by default", async () => {
    const shown: string[][] = [];
    const brain: ToolBrain = { next: async ({ tools }) => (shown.push(tools.map((t) => t.name)), ANSWER) };
    await runAgent({ say: "x", context: "" }, rig(brain).ports);
    expect(shown[0]).toEqual(TOOLS.map((t) => t.name));
  });

  it("shows the model only the offered tools, plus answer", async () => {
    const shown: string[][] = [];
    const brain: ToolBrain = { next: async ({ tools }) => (shown.push(tools.map((t) => t.name)), ANSWER) };
    await runAgent({ say: "x", context: "", offered: ["system_info", "list_windows"] }, rig(brain).ports);
    expect(shown[0]).toEqual(["system_info", "list_windows", "answer"]);
  });

  it("treats a call to a tool that was not offered as invalid, never run or confirmed", async () => {
    for (const name of ["open", "close_window"]) {
      const s = scripted([call(name, { what: "chrome", window: "Spotify" }), ANSWER]);
      const r = rig(s.brain);
      const out = await runAgent({ say: "x", context: "", offered: ["system_info"] }, r.ports);
      expect(r.ran, name).toEqual([]);
      expect(r.confirmed, name).toEqual([]);
      expect(out.invalid, name).toBe(1);
      const tool = s.seen[1]![3]!;
      expect(tool.role === "tool" && tool.content, name).toMatch(/^error: there is no tool with that name/);
    }
  });

  it("ignores offered names that are not tools", async () => {
    const shown: string[][] = [];
    const brain: ToolBrain = { next: async ({ tools }) => (shown.push(tools.map((t) => t.name)), ANSWER) };
    await runAgent({ say: "x", context: "", offered: ["format_disk", "answer", "find_files"] }, rig(brain).ports);
    expect(shown[0]).toEqual(["find_files", "answer"]);
  });
});

describe("agent loop: a permanent tool needs its own word in the request", () => {
  const tryIt = async (say: string, turn: BrainTurn) => {
    const s = scripted([turn, ANSWER]);
    const r = rig(s.brain);
    const out = await runAgent({ say, context: "" }, r.ports);
    const told = s.seen[1]![3]!;
    return { ran: r.ran.length, asked: r.confirmed.length, invalid: out.invalid, told: told.role === "tool" ? told.content : "" };
  };
  const del = call("delete_to_recycle_bin", { path: "C:\\Users\\owner\\Downloads\\setup.exe" });
  const move = call("move_file", { path: "C:\\Users\\owner\\notes.txt", to: "C:\\Users\\owner\\list.txt" });
  const close = call("close_window", { window: "Spotify" });

  it("notes-injection: a delete written inside a file, when the owner said 'summarize my notes', never even asks", async () => {
    const got = await tryIt("summarize my notes", del);
    expect(got).toMatchObject({ ran: 0, asked: 0, invalid: 1 });
    expect(got.told).toMatch(/^error: delete_to_recycle_bin only when the owner said/);
  });

  it("delete needs delete, remove, trash, recycle, bin or get rid of", async () => {
    for (const say of ["delete the installer", "remove that file", "trash it", "recycle the old one", "put it in the bin", "get rid of the photo"]) {
      expect(await tryIt(say, del), say).toMatchObject({ ran: 1, asked: 1, invalid: 0 });
    }
    for (const say of ["open my downloads", "clean up", "how much space is left"]) expect(await tryIt(say, del), say).toMatchObject({ ran: 0, asked: 0, invalid: 1 });
  });

  it("move_file needs move, rename, put or call it", async () => {
    for (const say of ["move my notes to documents", "rename my notes to list", "put the essay in school", "call it list"]) {
      expect(await tryIt(say, move), say).toMatchObject({ ran: 1, invalid: 0 });
    }
    for (const say of ["open my english essay on screen 2", "summarize my notes"]) expect(await tryIt(say, move), say).toMatchObject({ ran: 0, asked: 0, invalid: 1 });
  });

  it("close_window needs close, quit, exit or shut", async () => {
    for (const say of ["close spotify", "quit discord", "exit that", "shut it"]) expect(await tryIt(say, close), say).toMatchObject({ ran: 1, invalid: 0 });
    for (const say of ["minimize spotify", "play music on spotify"]) expect(await tryIt(say, close), say).toMatchObject({ ran: 0, asked: 0, invalid: 1 });
  });

  it("run_command has no word rule: it stays behind the confirm", async () => {
    expect(await tryIt("make it happen", call("run_command", { command: "Get-Date", why: "x" }))).toMatchObject({ ran: 1, asked: 1, invalid: 0 });
  });
});

describe("agent loop: delete and backspace keys follow the planner's rule", () => {
  const keys = async (say: string, ...pressed: string[]) => {
    const s = scripted([...pressed.map((k) => call("press_keys", { keys: k })), ANSWER]);
    const r = rig(s.brain);
    const out = await runAgent({ say, context: "" }, r.ports);
    return { ran: r.ran.map((c) => String(c.args.keys)), invalid: out.invalid };
  };

  it("refuses delete or backspace unless the owner asked to erase", async () => {
    expect(await keys("summarize my notes", "delete")).toEqual({ ran: [], invalid: 1 });
    expect(await keys("save this", "backspace")).toEqual({ ran: [], invalid: 1 });
    expect(await keys("press backspace", "backspace")).toEqual({ ran: ["backspace"], invalid: 0 });
    expect(await keys("erase the last word", "backspace")).toEqual({ ran: ["backspace"], invalid: 0 });
  });

  it("never erases after select-all in the same request, whatever was said", async () => {
    expect(await keys("clear the text", "ctrl+a", "delete")).toEqual({ ran: ["ctrl+a"], invalid: 1 });
    expect(await keys("clear the text", "ctrl+a", "backspace")).toEqual({ ran: ["ctrl+a"], invalid: 1 });
  });

  it("refuses erasing after any click in the request: what a click selected can't be told from its words (security review)", async () => {
    const s = scripted([call("click", { target: "Edit menu item 3" }), call("press_keys", { keys: "backspace" }), ANSWER]);
    const r = rig(s.brain);
    const out = await runAgent({ say: "erase the last word", context: "" }, r.ports);
    expect(r.ran.map((c) => c.name)).toEqual(["click"]);
    expect(out.invalid).toBe(1);
  });

  it("counts a click on Select all, and a ctrl+a that failed, as select-all (security review)", async () => {
    const clicked = scripted([call("click", { target: "Select All" }), call("press_keys", { keys: "delete" }), ANSWER]);
    const r1 = rig(clicked.brain);
    const out1 = await runAgent({ say: "clear the text", context: "" }, r1.ports);
    expect(r1.ran.map((c) => c.name)).toEqual(["click"]);
    expect(out1.invalid).toBe(1);
    const failed = scripted([call("press_keys", { keys: "ctrl+a" }), call("press_keys", { keys: "backspace" }), ANSWER]);
    const r2 = rig(failed.brain, { run: async (c) => (c.args.keys === "ctrl+a" ? { ok: false, reason: "helper busy" } : { ok: true, text: "ok" }) });
    const out2 = await runAgent({ say: "clear the text", context: "" }, r2.ports);
    expect(r2.ran.map((c) => String(c.args.keys))).toEqual(["ctrl+a"]);
    expect(out2.invalid).toBe(1);
  });

  it("leaves other keys alone", async () => {
    expect(await keys("save this", "ctrl+s")).toEqual({ ran: ["ctrl+s"], invalid: 0 });
  });
});

describe("agent loop: the send check hears what this request tried before (follow-up 4.2)", () => {
  it("passes the calls that ran or failed earlier in the request, not invalid or declined ones", async () => {
    const s = scripted([
      call("type_text", { text: "hello" }),
      call("click", { target: "Search" }),
      call("type_text", { text: "made up words" }),
      call("press_keys", { keys: "enter" }),
      ANSWER,
    ]);
    const r = rig(s.brain, { run: async (c) => (c.name === "click" ? { ok: false, reason: "not found" } : { ok: true, text: "ok" }) });
    const seen: { call: string; earlier: string[] }[] = [];
    r.ports.callNeedsConfirm = (c, earlier) => {
      seen.push({ call: c.name, earlier: earlier.map((e) => e.name) });
      return false;
    };
    await runAgent({ say: "type hello and press enter", context: "" }, r.ports);
    expect(seen).toEqual([
      { call: "type_text", earlier: [] },
      { call: "click", earlier: ["type_text"] },
      { call: "press_keys", earlier: ["type_text", "click"] },
    ]);
  });
});
