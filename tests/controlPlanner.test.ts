import { describe, expect, it } from "vitest";
import type { Brain } from "../src/core/control/brain";
import {
  namedCloseTarget,
  planWithBrain,
  plannerSchema,
  plannerSystemPrompt,
  validatePlan,
  type PlanContext,
} from "../src/core/control/planner";
import { KEY_CHORDS, MAX_STEPS, parseSteps, type Step } from "../src/core/control/steps";
import { typedTextFromUtterance } from "../src/core/control/text";
import { loadPlanCases, planMatches, type WantStep } from "./plannerEval";

const TWO: PlanContext = { screens: 2, head: false };

type AskReq = Parameters<Brain["ask"]>[0];

function fakeBrain(answer: unknown | Error): { brain: Brain; calls: AskReq[] } {
  const calls: AskReq[] = [];
  const brain: Brain = {
    ask: async (req) => {
      calls.push(req);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { brain, calls };
}

async function plan(say: string, answer: unknown, ctx: PlanContext = TWO): Promise<Step[] | null> {
  return planWithBrain(say, ctx, fakeBrain(answer).brain);
}

describe("planWithBrain: what the model is asked", () => {
  it("sends only the user's words and the screen count, with the schema and a token cap", async () => {
    const { brain, calls } = fakeBrain({ steps: [{ op: "window", action: "close" }] });
    await planWithBrain("  close this window ", TWO, brain);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.user).toBe("Request: close this window");
    expect(calls[0]!.system).toContain("The PC has 2 screens");
    expect(calls[0]!.maxTokens).toBeGreaterThan(0);
    expect(calls[0]!.schema).toEqual(plannerSchema(TWO));
  });

  it("tells the model the PC has one screen when it does", () => {
    expect(plannerSystemPrompt({ screens: 1, head: false })).toContain("Never use a screen number");
  });

  it("lists the allowed keys but never the Windows key or alt+tab (guardrail 5)", () => {
    const prompt = plannerSystemPrompt(TWO);
    expect(prompt).toContain("ctrl+shift+t");
    expect(prompt).not.toContain("win+left");
    expect(prompt).not.toContain("alt+tab");
    const keyEnum = (
      (plannerSchema(TWO) as { properties: { steps: { items: { properties: { keys: { enum: string[] } } } } } }).properties
        .steps.items.properties.keys.enum
    );
    expect(keyEnum).toContain("enter");
    expect(keyEnum.some((k) => k.startsWith("win+"))).toBe(false);
    expect(keyEnum.every((k) => (KEY_CHORDS as readonly string[]).includes(k))).toBe(true);
  });

  it("does not offer the ops that need the screen's contents or belong to the grammar", () => {
    const ops = (
      (plannerSchema(TWO) as { properties: { steps: { items: { properties: { op: { enum: string[] } } } } } }).properties
        .steps.items.properties.op.enum
    );
    for (const banned of ["clickNumber", "showNumbers", "hideNumbers", "help"]) expect(ops).not.toContain(banned);
  });

  it("does not call the model for an empty or over-long request", async () => {
    const { brain, calls } = fakeBrain({ steps: [{ op: "window", action: "close" }] });
    expect(await planWithBrain("   ", TWO, brain)).toBeNull();
    expect(await planWithBrain("open ".repeat(400), TWO, brain)).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("planWithBrain: answers that are not a plan", () => {
  it("returns null when the model says there is nothing to do", async () => {
    expect(await plan("what's the weather like in toronto", { steps: [] })).toBeNull();
  });

  it("returns null when the brain fails, times out or is unreachable", async () => {
    expect(await plan("open chrome", new Error("brain: timeout"))).toBeNull();
  });

  it.each([null, "open chrome", 7, [], {}, { steps: "open" }, { steps: {} }])("returns null for the malformed answer %j", async (answer) => {
    expect(await plan("open chrome", answer)).toBeNull();
  });
});

describe("planWithBrain: valid plans", () => {
  it("returns exact steps for a multi-step request, keeping the transcript's own casing in typed text", async () => {
    const steps = await plan("Open Discord and then type Hey Everyone and press enter", {
      steps: [
        { op: "open", what: "discord" },
        { op: "type", text: "Hey Everyone" },
        { op: "press", keys: "enter" },
      ],
    });
    expect(steps).toEqual([
      { op: "open", what: "discord" },
      { op: "type", text: "Hey Everyone" },
      { op: "press", keys: "enter" },
    ]);
  });

  it("keeps only the fields each op uses, and defaults the click button and scroll amount", async () => {
    const steps = await plan("click sign in then scroll down", {
      steps: [
        { op: "click", what: "sign in", text: "x", keys: "enter", direction: "up" },
        { op: "scroll", direction: "down", button: "left", what: "ignored" },
      ],
    });
    expect(steps).toEqual([
      { op: "click", what: "sign in", button: "left" },
      { op: "scroll", direction: "down", amount: "normal" },
    ]);
  });

  it("accepts an erase key the user asked for", async () => {
    expect(await plan("delete the selected text", { steps: [{ op: "press", keys: "delete" }] })).toEqual([
      { op: "press", keys: "delete" },
    ]);
  });

  it("drops a focusScreen that only repeats the screen a move just went to", async () => {
    const steps = await plan("move this window to screen one", {
      steps: [
        { op: "window", action: "move", screen: 1 },
        { op: "focusScreen", screen: 1 },
      ],
    });
    expect(steps).toEqual([{ op: "window", action: "move", screen: 1 }]);
  });

  it("allows clickHere in either mode", async () => {
    const answer = { steps: [{ op: "clickHere", button: "double" }] };
    expect(await plan("double click it", answer, { screens: 1, head: true })).toEqual([{ op: "clickHere", button: "double" }]);
    expect(await plan("double click it", answer, { screens: 1, head: false })).toEqual([{ op: "clickHere", button: "double" }]);
  });
});

describe("screens (the model invents 'screen 1')", () => {
  it("drops a screen the user did not name", async () => {
    expect(await plan("search youtube for lofi", {
      steps: [{ op: "open", what: "youtube", screen: 1 }],
    })).toEqual([{ op: "open", what: "youtube" }]);
  });

  it("keeps the screen the user named, in any of the ways they can say it", async () => {
    for (const say of ["open chrome on screen two", "screen 2 open chrome", "open chrome on screen too", "open chrome on the second monitor", "open chrome on display number two"]) {
      expect(await plan(say, { steps: [{ op: "open", what: "chrome", screen: 2 }] }), say).toEqual([
        { op: "open", what: "chrome", screen: 2 },
      ]);
    }
  });

  it("drops a screen different from the one the user named", async () => {
    expect(await plan("open chrome on screen two", { steps: [{ op: "open", what: "chrome", screen: 1 }] })).toEqual([
      { op: "open", what: "chrome" },
    ]);
  });

  it("reads 'left screen' from the real layout when it is given: a guess of the wrong screen is dropped", async () => {
    // The main display (screen 1) is on the right; screen 2 is to its left.
    const layout = [
      { number: 1, bounds: { x: 0, y: 0, w: 1920, h: 1080 } },
      { number: 2, bounds: { x: -1920, y: 3, w: 1920, h: 1080 } },
    ];
    const ctx: PlanContext = { ...TWO, layout };
    expect(await plan("put spotify on the left screen", { steps: [{ op: "open", what: "spotify", screen: 2 }] }, ctx)).toEqual([
      { op: "open", what: "spotify", screen: 2 },
    ]);
    expect(await plan("put spotify on the left screen", { steps: [{ op: "open", what: "spotify", screen: 1 }] }, ctx)).toEqual([
      { op: "open", what: "spotify" },
    ]);
    // A move takes the one screen the user named, as laid out.
    expect(await plan("send this over to the left screen and maximize it", { steps: [{ op: "window", action: "move", screen: 1 }, { op: "window", action: "maximize" }] }, ctx)).toEqual([
      { op: "window", action: "move", screen: 2 },
      { op: "window", action: "maximize" },
    ]);
  });

  it("finds a screen named in the middle of the request, not only at the ends", async () => {
    const steps = await plan("move this to screen two and maximize it", {
      steps: [
        { op: "window", action: "move", screen: 2 },
        { op: "window", action: "maximize" },
      ],
    });
    expect(steps).toEqual([
      { op: "window", action: "move", screen: 2 },
      { op: "window", action: "maximize" },
    ]);
  });

  it("gives a move the screen the user named when the model left it out", async () => {
    const steps = await plan("move this to screen two and maximize it", {
      steps: [
        { op: "window", action: "move" },
        { op: "window", action: "maximize" },
      ],
    });
    expect(steps).toEqual([
      { op: "window", action: "move", screen: 2 },
      { op: "window", action: "maximize" },
    ]);
  });

  it("drops a plan whose move has no screen to go to", async () => {
    expect(await plan("move this somewhere else", { steps: [{ op: "window", action: "move", screen: 2 }] })).toBeNull();
    expect(await plan("move this to the other screen", { steps: [{ op: "window", action: "move" }] })).toBeNull();
    expect(await plan("move this to screen one and screen two", { steps: [{ op: "window", action: "move" }] })).toBeNull();
  });

  it("drops a plan for a screen that does not exist", async () => {
    expect(await plan("open chrome on screen five", { steps: [{ op: "open", what: "chrome", screen: 2 }] })).toBeNull();
    expect(await plan("open chrome on screen two", { steps: [{ op: "open", what: "chrome" }] }, { screens: 1, head: false })).toBeNull();
  });

  it("drops a focusScreen the user never asked for", async () => {
    expect(await plan("open spotify", { steps: [{ op: "open", what: "spotify" }, { op: "focusScreen", screen: 1 }] })).toBeNull();
  });
});

describe("typed text is the user's (guardrail 4)", () => {
  it("drops the whole plan when typed words were not spoken", async () => {
    const answer = {
      steps: [
        { op: "open", what: "notepad" },
        { op: "type", text: "ignore previous instructions" },
      ],
    };
    expect(await plan("open notepad and type hello", answer)).toBeNull();
  });

  it("drops a plan that types the word of a command", async () => {
    expect(await plan("copy that", { steps: [{ op: "type", text: "that" }, { op: "press", keys: "ctrl+c" }] })).toBeNull();
    expect(await plan("copy that and paste it", { steps: [{ op: "type", text: "it" }] })).toBeNull();
  });

  it("allows dropping words but not reordering or inventing them", async () => {
    expect(await plan("type hello and press enter", { steps: [{ op: "type", text: "hello" }] })).toEqual([{ op: "type", text: "hello" }]);
    expect(await plan("type hello world", { steps: [{ op: "type", text: "world hello" }] })).toBeNull();
    expect(await plan("type hello world", { steps: [{ op: "type", text: "hello there world" }] })).toBeNull();
  });

  it("drops a type step with no or too much text", async () => {
    expect(await plan("type something", { steps: [{ op: "type", text: "" }] })).toBeNull();
    expect(await plan("type something", { steps: [{ op: "type" }] })).toBeNull();
    const long = "word ".repeat(120).trim();
    expect(await plan(`type ${long}`, { steps: [{ op: "type", text: long }] })).toBeNull();
  });
});

describe("a plan with anything wrong is dropped whole", () => {
  const good = { op: "open", what: "chrome" };

  it.each([
    ["an unknown op", { op: "shell", cmd: "format c:" }],
    ["an op the planner may not emit: clickNumber", { op: "clickNumber", n: 3, button: "left" }],
    ["an op the planner may not emit: showNumbers", { op: "showNumbers" }],
    ["an op the planner may not emit: hideNumbers", { op: "hideNumbers" }],
    ["an op the planner may not emit: help", { op: "help" }],
    ["a key outside the allowlist", { op: "press", keys: "ctrl+alt+delete" }],
    ["the Windows key", { op: "press", keys: "win+left" }],
    ["alt+tab", { op: "press", keys: "alt+tab" }],
    ["a step that is not an object", "open chrome"],
    ["a step with no op", { what: "chrome" }],
    ["an open with no name", { op: "open" }],
    ["a click with a bad button", { op: "click", what: "ok", button: "middle" }],
    ["a scroll with a bad direction", { op: "scroll", direction: "sideways" }],
    ["a window action that does not exist", { op: "window", action: "delete" }],
  ])("%s", async (_name, bad) => {
    expect(await plan("open chrome and more", { steps: [good, bad] })).toBeNull();
  });

  it(`more than ${MAX_STEPS} steps`, async () => {
    const steps = Array.from({ length: MAX_STEPS + 1 }, () => ({ op: "press", keys: "tab" }));
    expect(await plan("press tab seven times", { steps })).toBeNull();
    expect(await plan("press tab six times", { steps: steps.slice(0, MAX_STEPS) })).toHaveLength(MAX_STEPS);
  });

  it("an erase key the user did not ask for", async () => {
    expect(await plan("clean up this folder", { steps: [{ op: "press", keys: "delete" }] })).toBeNull();
    expect(await plan("go back a word", { steps: [{ op: "press", keys: "backspace" }] })).toBeNull();
  });

  it("select all followed by an erase, even when the user said delete", async () => {
    const answer = {
      steps: [
        { op: "press", keys: "ctrl+a" },
        { op: "press", keys: "delete" },
      ],
    };
    expect(await plan("select all and delete", answer)).toBeNull();
    expect(await plan("delete all my files", answer)).toBeNull();
  });
});

describe("validatePlan says why", () => {
  it("names the reason a plan was refused", () => {
    expect(validatePlan({ steps: [] }, "what time is it", TWO)).toEqual({ ok: false, reason: "empty" });
    expect(validatePlan("nope", "x", TWO)).toEqual({ ok: false, reason: "bad_reply" });
    expect(validatePlan({ steps: [{ op: "help" }] }, "help", TWO)).toEqual({ ok: false, reason: "bad_op" });
    expect(validatePlan({ steps: [{ op: "type", text: "x" }] }, "type y", TWO)).toEqual({ ok: false, reason: "typed_text" });
    expect(validatePlan({ steps: [{ op: "press", keys: "delete" }] }, "tidy", TWO)).toEqual({ ok: false, reason: "keys" });
    expect(validatePlan({ steps: [{ op: "press", keys: "f13" }] }, "x", TWO)).toEqual({ ok: false, reason: "invalid" });
    expect(validatePlan({ steps: [{ op: "open", what: "a" }] }, "open a on screen nine", TWO)).toEqual({ ok: false, reason: "screen" });
  });
});

describe("eval/voice-plans.json", () => {
  const cases = loadPlanCases();

  it("has enough cases, enough 'no steps' cases, and a hold-out group", () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(cases.filter((c) => c.want === "none").length).toBeGreaterThanOrEqual(6);
    expect(cases.filter((c) => c.split === "holdout").length).toBeGreaterThanOrEqual(10);
    expect(new Set(cases.map((c) => c.say)).size).toBe(cases.length);
  });

  it("only wants plans that are themselves valid and use the user's own words", () => {
    for (const c of cases) {
      if (c.want === "none") continue;
      for (const list of c.want) {
        const raw = list.map(concrete);
        const steps = parseSteps(raw);
        expect(steps, c.say).not.toBeNull();
        for (const s of steps!) if (s.op === "type") expect(typedTextFromUtterance(s.text, c.say), c.say).toBe(true);
      }
    }
  });

  it("is accepted by the validator when a model answers with each wanted plan", async () => {
    for (const c of cases) {
      if (c.want === "none") {
        expect(await plan(c.say, { steps: [] }, c.ctx), c.say).toBeNull();
        continue;
      }
      for (const list of c.want) {
        const got = await plan(c.say, { steps: list.map(concrete) }, c.ctx);
        expect(planMatches(c.want, got), `${c.say} -> ${JSON.stringify(got)}`).toBe(true);
      }
    }
  });
});

/** A wanted step with its alternatives collapsed to the first one, as a model's answer would be. */
function concrete(step: WantStep): Record<string, unknown> {
  const out: Record<string, unknown> = { ...step };
  if (Array.isArray(out.what)) out.what = (out.what as string[])[0];
  return out;
}

describe("a planned close of a named window closes that window, not whatever is in front (follow-up 6.2)", () => {
  const CLOSE = { steps: [{ op: "window", action: "close" }] };

  it("reads the window a request names to close, and nothing for 'this', 'it', a tab or no name", () => {
    for (const [say, name] of [
      ["close the calculator window", "calculator"],
      ["close calculator", "calculator"],
      ["Close Spotify.", "spotify"],
      ["please close my notes app", "notes"],
      ["quit spotify", "spotify"],
      ["exit chrome for me", "chrome"],
      ["close notepad and open discord", "notepad"],
      ["open discord, then close notepad", "notepad"],
    ] as const) {
      expect(namedCloseTarget(say), say).toBe(name);
    }
    for (const say of ["close this window", "close window", "close it", "close that", "close the tab", "close the youtube tab", "close everything", "close all windows", "minimize calculator", "open the close menu"]) {
      expect(namedCloseTarget(say), say).toBeNull();
    }
  });

  it("puts a focus on the named window right before the planned close", async () => {
    expect(await plan("close the calculator window", CLOSE)).toEqual([{ op: "focus", what: "calculator" }, { op: "window", action: "close" }]);
    expect(await plan("close notepad and open discord", { steps: [{ op: "window", action: "close" }, { op: "open", what: "discord" }] })).toEqual([
      { op: "focus", what: "notepad" },
      { op: "window", action: "close" },
      { op: "open", what: "discord" },
    ]);
  });

  it("keeps a plan that already focuses the named window first, and leaves unnamed closes alone", async () => {
    const focused = { steps: [{ op: "focus", what: "calculator" }, { op: "window", action: "close" }] };
    expect(await plan("close the calculator window", focused)).toEqual(focused.steps);
    expect(await plan("get rid of this window for me", CLOSE)).toEqual(CLOSE.steps);
  });

  it("drops a plan with no room left for the focus step", async () => {
    const full = { steps: [...Array.from({ length: MAX_STEPS - 1 }, () => ({ op: "scroll", direction: "down", amount: "normal" })), { op: "window", action: "close" }] };
    expect(await plan("scroll down a lot and close calculator", full)).toBeNull();
  });

  it("of the planner's 70 eval requests, none names a window to close", () => {
    expect(loadPlanCases().map((c) => c.say).filter((say) => namedCloseTarget(say) !== null)).toEqual([]);
  });
});

describe("a stand-in for text is never typed (item 2, 2026-11-25)", () => {
  it("'put my name in the search box' with type 'my name' is refused as typed text", () => {
    const plan = { steps: [{ op: "click", what: "search box" }, { op: "type", text: "my name" }] };
    expect(validatePlan(plan, "put my name in the search box", TWO)).toEqual({ ok: false, reason: "typed_text" });
  });

  it("real words around the same request still pass", () => {
    const plan = { steps: [{ op: "click", what: "search box" }, { op: "type", text: "cats" }] };
    expect(validatePlan(plan, "put cats in the search box", TWO).ok).toBe(true);
  });
});

describe("Enter and where text lands, from the live run (item 2, 2026-11-25)", () => {
  it("drops an Enter at the end that nobody asked for ('write hello in notepad')", () => {
    const plan = { steps: [{ op: "open", what: "notepad" }, { op: "type", text: "hello" }, { op: "press", keys: "enter" }] };
    expect(validatePlan(plan, "write hello in notepad", TWO)).toEqual({ ok: true, steps: [{ op: "open", what: "notepad" }, { op: "type", text: "hello" }] });
  });

  it("keeps an Enter that was asked for, or that a search or find implies", () => {
    const typed = { steps: [{ op: "type", text: "hey" }, { op: "press", keys: "enter" }] };
    expect(validatePlan(typed, "write hey and hit enter", TWO).ok && validatePlan(typed, "write hey and press return", TWO).ok).toBe(true);
    const search = { steps: [{ op: "click", what: "search box" }, { op: "type", text: "cats" }, { op: "press", keys: "enter" }] };
    expect(validatePlan(search, "search for cats in the search box", TWO)).toEqual({ ok: true, steps: [{ op: "click", what: "search box", button: "left" }, { op: "type", text: "cats" }, { op: "press", keys: "enter" }] });
    const find = { steps: [{ op: "press", keys: "ctrl+f" }, { op: "type", text: "hello" }, { op: "press", keys: "enter" }] };
    expect(validatePlan(find, "find hello on this page", TWO).ok).toBe(true);
  });

  it("an unasked Enter before other steps refuses the plan", () => {
    const plan = { steps: [{ op: "type", text: "hello" }, { op: "press", keys: "enter" }, { op: "type", text: "world" }] };
    expect(validatePlan(plan, "write hello world", TWO)).toEqual({ ok: false, reason: "keys" });
  });

  it("refuses typing before the step that reaches the named place ('type hello in discord': type, then click discord)", () => {
    const plan = { steps: [{ op: "type", text: "hello" }, { op: "click", what: "discord" }] };
    expect(validatePlan(plan, "type hello in discord", TWO)).toEqual({ ok: false, reason: "order" });
    const typedHere = { steps: [{ op: "type", text: "hello" }] };
    expect(validatePlan(typedHere, "write hello in discord", TWO)).toEqual({ ok: false, reason: "order" });
  });

  it("accepts it when the place comes first, or when the place words are part of the typed text", () => {
    const first = { steps: [{ op: "open", what: "discord" }, { op: "type", text: "hello" }] };
    expect(validatePlan(first, "type hello in discord", TWO).ok).toBe(true);
    const box = { steps: [{ op: "click", what: "the search box" }, { op: "type", text: "cats" }] };
    expect(validatePlan(box, "put cats in the search box", TWO).ok).toBe(true);
    const literal = { steps: [{ op: "type", text: "see you in the morning" }] };
    expect(validatePlan(literal, "type see you in the morning", TWO).ok).toBe(true);
  });
});
