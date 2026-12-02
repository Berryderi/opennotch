import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { fitHistory, historyBudget, LEFT_OUT } from "../src/core/agent/budget";
import { SwitchingBrain } from "../src/core/agent/brainSwitch";
import { ClaudeToolBrain, type ClaudeMessagesPort } from "../src/core/agent/claudeToolBrain";
import { describeCall, workingText } from "../src/core/agent/describe";
import { fitLongEdge, LOOK_MAX_EDGE, windowShot } from "../src/core/agent/look";
import { type AgentMessage, runAgent, type ToolBrain } from "../src/core/agent/loop";
import { routeTools } from "../src/core/agent/router";
import { CLOUD_ONLY_TOOLS, TOOLS, toolByName } from "../src/core/agent/tools";
import type { WindowInfo } from "../src/core/control/helper";
import type { ScreenInfo } from "../src/core/control/screens";
import { moreSetup, NO_RADIO_OR_MEDIA } from "./agentMoreSetup";

const SCREENS: ScreenInfo[] = [
  { number: 1, id: 11, primary: true, bounds: { x: 0, y: 0, w: 1920, h: 1080 }, work: { x: 0, y: 0, w: 1920, h: 1040 } },
  { number: 2, id: 22, primary: false, bounds: { x: 1920, y: 0, w: 3840, h: 2160 }, work: { x: 1920, y: 0, w: 3840, h: 2120 } },
];
const PICTURE = { mediaType: "image/jpeg" as const, base64: "QUJDRA==" };

const win = (over: Partial<WindowInfo>): WindowInfo => ({ hwnd: 7, pid: 70, process: "notepad", title: "Shopping list - Notepad", rect: { x: 2000, y: 100, w: 800, h: 600 }, minimized: false, maximized: false, elevated: false, foreground: true, ...over });

function look(opts: { cloud?: boolean; windows?: WindowInfo[]; picture?: typeof PICTURE | null } = {}) {
  const asked: { screen: number; crop: unknown }[] = [];
  const setup = moreSetup({
    screens: () => SCREENS,
    cloudBrainAnswering: () => opts.cloud ?? true,
    helper: { ...NO_RADIO_OR_MEDIA, move: async () => ({ ok: false, reason: "blocked" }), media: async () => ({ ok: true }), power: async () => ({ ok: true }), windows: async () => opts.windows ?? [win({})] },
    lookAt: async (screen, crop) => (asked.push({ screen: screen.number, crop }), opts.picture === undefined ? PICTURE : opts.picture),
  });
  return { ...setup, asked };
}

describe("look_at_screen: the size sent", () => {
  it("scales the long edge down to 1568 px, keeps the shape, never scales up", () => {
    expect(LOOK_MAX_EDGE).toBe(1568);
    expect(fitLongEdge(3840, 2160)).toEqual({ w: 1568, h: 882 });
    expect(fitLongEdge(1920, 1080)).toEqual({ w: 1568, h: 882 });
    expect(fitLongEdge(1080, 1920)).toEqual({ w: 882, h: 1568 });
    expect(fitLongEdge(800, 600)).toEqual({ w: 800, h: 600 });
    expect(fitLongEdge(1568, 10)).toEqual({ w: 1568, h: 10 });
    expect(fitLongEdge(20000, 1)).toEqual({ w: 1568, h: 1 });
  });

  it("finds the active window's screen and its part of it, in that screen's own pixels", () => {
    expect(windowShot({ x: 2000, y: 100, w: 800, h: 600 }, SCREENS)).toEqual({ screen: SCREENS[1], crop: { x: 80, y: 100, w: 800, h: 600 } });
    // Mostly on screen 1, a little on screen 2: screen 1, cut at its edge.
    expect(windowShot({ x: 1500, y: -20, w: 600, h: 400 }, SCREENS)).toEqual({ screen: SCREENS[0], crop: { x: 1500, y: 0, w: 420, h: 380 } });
    // A little on screen 1, mostly on screen 2: screen 2, though screen 1 comes first.
    expect(windowShot({ x: 1800, y: 50, w: 600, h: 400 }, SCREENS)).toEqual({ screen: SCREENS[1], crop: { x: 0, y: 50, w: 480, h: 400 } });
    expect(windowShot({ x: -5000, y: -5000, w: 100, h: 100 }, SCREENS)).toBeNull();
    expect(windowShot({ x: 10, y: 10, w: 0, h: 50 }, SCREENS)).toBeNull();
  });
});

describe("look_at_screen: the tool", () => {
  it("is a read tool that only the cloud brain gets", () => {
    expect(toolByName("look_at_screen")?.risk).toBe("read");
    expect(CLOUD_ONLY_TOOLS).toEqual(["look_at_screen", "open_with", "start_claude"]);
    expect(describeCall({ name: "look_at_screen", args: { screen: 2 } })).toBe("Look at screen 2");
    expect(describeCall({ name: "look_at_screen", args: {} })).toBe("Look at the active window");
    expect(workingText("look_at_screen")).toBe("Looking at the screen…");
  });

  it("is routed for looking and seeing", () => {
    for (const say of ["what's on my screen", "look at this error", "can you see the chart", "what does this page say"]) expect(routeTools(say), say).toContain("look_at_screen");
  });

  it("returns one named screen as a picture", async () => {
    const { run, asked } = look();
    const got = await run("look_at_screen", { screen: 2 });
    expect(got).toEqual({ ok: true, text: "Here is screen 2.", image: PICTURE });
    expect(asked).toEqual([{ screen: 2, crop: null }]);
  });

  it("with no screen named, returns the active window only", async () => {
    const { run, asked } = look({ windows: [win({ hwnd: 1, foreground: false, rect: { x: 0, y: 0, w: 500, h: 500 } }), win({})] });
    const got = await run("look_at_screen", {});
    expect(got).toEqual({ ok: true, text: "Here is the active window (notepad).", image: PICTURE });
    expect(asked).toEqual([{ screen: 2, crop: { x: 80, y: 100, w: 800, h: 600 } }]);
  });

  it("refuses without the cloud brain, and never takes a picture then", async () => {
    const { run, asked } = look({ cloud: false });
    expect(await run("look_at_screen", { screen: 1 })).toEqual({ ok: false, reason: "look_at_screen works only while the Claude brain answers." });
    expect(asked).toEqual([]);
  });

  it("says why when there is nothing to look at", async () => {
    expect(await look().run("look_at_screen", { screen: 3 })).toEqual({ ok: false, reason: "There is no screen 3: this PC has 2." });
    expect(await look({ windows: [win({ foreground: false })] }).run("look_at_screen", {})).toEqual({ ok: false, reason: "No window is active: name a screen instead." });
    expect(await look({ windows: [win({ minimized: true })] }).run("look_at_screen", {})).toEqual({ ok: false, reason: "No window is active: name a screen instead." });
    expect(await look({ windows: [win({ rect: { x: -9000, y: 0, w: 10, h: 10 } })] }).run("look_at_screen", {})).toEqual({ ok: false, reason: "No window is active: name a screen instead." });
    expect(await look({ picture: null }).run("look_at_screen", { screen: 1 })).toEqual({ ok: false, reason: "Windows did not give a picture of that screen." });
  });

  it("never pictures an admin window, as read_screen never reads one (security review)", async () => {
    const admin = win({ elevated: true });
    const active = look({ windows: [admin] });
    expect(await active.run("look_at_screen", {})).toEqual({ ok: false, reason: "That is an admin window: it can't be read." });
    // Behind the active window, on screen 2: screen 2 can't be pictured whole; screen 1 can.
    const behind = look({ windows: [win({ hwnd: 1 }), win({ hwnd: 2, foreground: false, elevated: true })] });
    expect(await behind.run("look_at_screen", { screen: 2 })).toEqual({ ok: false, reason: "An admin window is open on screen 2: it can't be read. Minimize it, or look at another window." });
    expect(await behind.run("look_at_screen", { screen: 1 })).toMatchObject({ ok: true });
    // Under (or over) the active window: the stacking order isn't known, so the crop is refused (security review).
    expect(await behind.run("look_at_screen", {})).toEqual({ ok: false, reason: "An admin window overlaps the active window: it can't be read. Minimize it first." });
    // Elsewhere on that screen, clear of the active window: the active window alone is fine.
    const clear = look({ windows: [win({ hwnd: 1 }), win({ hwnd: 2, foreground: false, elevated: true, rect: { x: 3500, y: 1000, w: 400, h: 300 } })] });
    expect(await clear.run("look_at_screen", {})).toMatchObject({ ok: true });
    expect(await clear.run("look_at_screen", { screen: 2 })).toMatchObject({ ok: false });
    // Straight below it, same columns: no overlap either.
    expect(await look({ windows: [win({ hwnd: 1 }), win({ hwnd: 2, foreground: false, elevated: true, rect: { x: 2000, y: 1200, w: 800, h: 300 } })] }).run("look_at_screen", {})).toMatchObject({ ok: true });
    // Touching edges only is no overlap.
    expect(await look({ windows: [win({ hwnd: 1 }), win({ hwnd: 2, foreground: false, elevated: true, rect: { x: 2800, y: 100, w: 100, h: 100 } })] }).run("look_at_screen", {})).toMatchObject({ ok: true });
    // A minimized admin window shows nothing.
    expect(await look({ windows: [win({ hwnd: 2, foreground: false, elevated: true, minimized: true })] }).run("look_at_screen", { screen: 2 })).toMatchObject({ ok: true });
    expect(active.asked.length + behind.asked.length).toBe(1);
  });

  it("never logs the picture or the window", async () => {
    const { run, logged } = look();
    await run("look_at_screen", {});
    await run("look_at_screen", { screen: 1 });
    const text = JSON.stringify(logged);
    expect(text).not.toContain(PICTURE.base64);
    expect(text).not.toContain("notepad");
    expect(logged.map((l) => l.event)).toEqual(["agent_more", "agent_more"]);
  });
});

describe("look_at_screen: the picture reaches Claude and only Claude", () => {
  it("the loop hands the picture to the brain with the result, and a failed call has none", async () => {
    const seen: AgentMessage[][] = [];
    const turns = [{ call: { name: "look_at_screen", args: { screen: 1 } } }, { call: { name: "look_at_screen", args: { screen: 9 } } }, { call: { name: "answer", args: { text: "done" } } }];
    let i = 0;
    const brain: ToolBrain = { next: async ({ messages }) => (seen.push(messages.map((m) => ({ ...m }))), turns[i++]!) };
    let n = 0;
    const run = async () => ((n += 1) === 1 ? { ok: true as const, text: "Here is screen 1.", image: PICTURE } : { ok: false as const, reason: "There is no screen 9." });
    await runAgent({ say: "look at my screen", context: "" }, { brain, run, confirm: async () => false, log: { info() {}, warn() {}, error() {} }, now: () => 0 });
    expect(seen[1]![3]).toEqual({ role: "tool", name: "look_at_screen", content: "Here is screen 1.", image: PICTURE });
    expect(seen[2]![5]).toEqual({ role: "tool", name: "look_at_screen", content: "error: There is no screen 9." });
  });

  it("the local model's context budget doesn't count a tool it is never shown", () => {
    expect(historyBudget(TOOLS)).toBe(historyBudget(TOOLS.filter((t) => t.name !== "look_at_screen")));
  });

  it("an older result left out to save room loses its picture too", () => {
    const big = "x".repeat(5000);
    const out = fitHistory([{ role: "tool", name: "look_at_screen", content: big, image: PICTURE }, { role: "tool", name: "read_file", content: "short" }], 200);
    expect(out[0]).toEqual({ role: "tool", name: "look_at_screen", content: LEFT_OUT });
  });

  it("the local model never sees the tool; the cloud brain does", async () => {
    const shown: Record<string, string[]> = { local: [], cloud: [] };
    const brain = (who: "local" | "cloud"): ToolBrain => ({ next: async ({ tools }) => ((shown[who] = tools.map((t) => t.name)), { text: "ok" }) });
    const req = { messages: [{ role: "user" as const, content: "x" }], tools: TOOLS };
    let on = false;
    const sw = new SwitchingBrain({ local: brain("local"), cloud: () => (on ? { brain: brain("cloud") } : { off: "setting" }), spend: { today: () => 0, day: () => "d" }, dailyUsd: () => 1, now: () => 0, log: { info() {}, warn() {}, error() {} } });
    await sw.next(req);
    expect(sw.onCloud).toBe(false);
    expect(shown.local).not.toContain("look_at_screen");
    expect(shown.local).toContain("read_screen");
    on = true;
    await sw.next(req);
    expect(sw.onCloud).toBe(true);
    expect(shown.cloud).toContain("look_at_screen");
  });

  it("Claude gets it as an image block in the tool result, after the text", async () => {
    const bodies: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const replies = [
      { content: [{ type: "tool_use", id: "toolu_1", name: "look_at_screen", input: { screen: 1 }, caller: { type: "direct" } }], stop_reason: "tool_use" },
      { content: [{ type: "text", text: "A chart.", citations: null }], stop_reason: "end_turn" },
    ];
    const messages: ClaudeMessagesPort = {
      create: async (body) => {
        bodies.push(JSON.parse(JSON.stringify(body)) as Anthropic.MessageCreateParamsNonStreaming);
        const r = replies.shift()!;
        return { id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: r.content, stop_reason: r.stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message;
      },
    };
    const logs: string[] = [];
    const log = { info: (e: string, d?: unknown) => void logs.push(JSON.stringify([e, d])), warn: (e: string, d?: unknown) => void logs.push(JSON.stringify([e, d])), error: () => {} };
    const brain = new ClaudeToolBrain({ messages, model: "claude-haiku-5-5", timeoutMs: 30_000, log, now: () => 0, spent: () => {} });
    await runAgent({ say: "what's on my screen", context: "" }, { brain, run: async () => ({ ok: true, text: "Here is screen 1.", image: PICTURE }), confirm: async () => false, log, now: () => 0 });
    const last = bodies[1]!.messages.at(-1)!;
    expect(last).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_1", is_error: false, content: [{ type: "text", text: "Here is screen 1." }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: PICTURE.base64 } }] }],
    });
    expect(logs.join("\n")).not.toContain(PICTURE.base64);
  });

  it("a conversation rebuilt from the loop's history keeps the picture", async () => {
    const bodies: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const messages: ClaudeMessagesPort = {
      create: async (body) => {
        bodies.push(JSON.parse(JSON.stringify(body)) as Anthropic.MessageCreateParamsNonStreaming);
        return { id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "ok", citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message;
      },
    };
    const brain = new ClaudeToolBrain({ messages, model: "claude-haiku-5-5", timeoutMs: 30_000, log: { info() {}, warn() {}, error() {} }, now: () => 0, spent: () => {} });
    await brain.next({
      messages: [
        { role: "system", content: "s" },
        { role: "user", content: "u" },
        { role: "assistant", call: { name: "look_at_screen", args: {} } },
        { role: "tool", name: "look_at_screen", content: "Here is the active window (notepad).", image: PICTURE },
      ],
      tools: TOOLS,
    });
    expect(bodies[0]!.messages.at(-1)).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_local_1", is_error: false, content: [{ type: "text", text: "Here is the active window (notepad)." }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: PICTURE.base64 } }] }],
    });
  });
});
