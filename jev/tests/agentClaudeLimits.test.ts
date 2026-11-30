// The Claude brain's requests against the Messages API's documented limits, without the network (brief
// claude-brain-http, 2026-11-29: 31 of 42 requests failed with an HTTP error on their first ask). Strict tool use's
// limits, from https://platform.claude.com/docs/en/build-with-claude/structured-outputs ("Schema complexity limits"
// and "JSON Schema limitations", read 2026-11-29): at most 20 strict tools in a request, 24 optional parameters and
// 16 union-typed parameters across all strict schemas, and only the supported keywords. Past any of them the API
// answers 400 before the model runs.
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { type AgentSlots, appSlots, composeRunner } from "../src/control/agentRunner";
import type { AgentActRunner } from "../src/control/agentActTools";
import type { AgentPermRunner } from "../src/control/agentPermTools";
import { ClaudeToolBrain, type ClaudeMessagesPort, toClaudeTools } from "../src/core/agent/claudeToolBrain";
import { runAgent } from "../src/core/agent/loop";
import { routeTools, TOOL_GROUPS, type ToolGroup } from "../src/core/agent/router";
import { TOOLS } from "../src/core/agent/tools";

const LIMITS = { strictTools: 20, optionalParams: 24, unionParams: 16 };
/**
 * The every-route check below builds and checks each distinct tool set the router can pick (over 100): about 2 s
 * alone, but over vitest's 5 s default in the full parallel suite on a busy PC (seen 2026-11-29 with PocketNotch running).
 */
const EVERY_ROUTE_TIMEOUT_MS = 30_000;
/** Keywords strict schemas reject (numbers, strings, combinators), or accept only in a narrow form (minItems). */
const UNSUPPORTED = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "oneOf", "not", "maxItems", "uniqueItems"];

/** Every documented limit the request breaks: empty when the API would take it. */
function limitProblems(tools: readonly Anthropic.ToolUnion[]): string[] {
  const strict = tools.filter((t): t is Anthropic.Tool => "strict" in t && t.strict === true);
  const problems: string[] = [];
  if (strict.length > LIMITS.strictTools) problems.push(`${strict.length} strict tools (limit ${LIMITS.strictTools})`);
  let optional = 0;
  let unions = 0;
  for (const tool of strict) {
    const schema = tool.input_schema as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
    const props = Object.entries(schema.properties ?? {});
    optional += props.filter(([name]) => !(schema.required ?? []).includes(name)).length;
    unions += props.filter(([, p]) => "anyOf" in p || Array.isArray(p.type)).length;
    walk(tool.input_schema, (node) => {
      for (const key of UNSUPPORTED) if (key in node) problems.push(`${tool.name}: ${key}`);
      if (typeof node.minItems === "number" && node.minItems > 1) problems.push(`${tool.name}: minItems ${node.minItems}`);
      if (node.type === "object" && node.additionalProperties !== false) problems.push(`${tool.name}: additionalProperties`);
      if (Array.isArray(node.enum) && node.enum.some((v) => v !== null && typeof v === "object")) problems.push(`${tool.name}: complex enum`);
      if (typeof node.pattern === "string" && /\\[bB1-9]|\(\?[=!<]/.test(node.pattern)) problems.push(`${tool.name}: pattern`);
    });
  }
  if (optional > LIMITS.optionalParams) problems.push(`${optional} optional parameters (limit ${LIMITS.optionalParams})`);
  if (unions > LIMITS.unionParams) problems.push(`${unions} union parameters (limit ${LIMITS.unionParams})`);
  return problems;
}

function walk(node: unknown, visit: (n: Record<string, unknown>) => void): void {
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit));
  visit(node as Record<string, unknown>);
  for (const v of Object.values(node)) walk(v, visit);
}

/** The tools the app offers (main.ts's slots), with run_command on or off. */
function appOffered(commands: boolean): readonly string[] {
  const run = async () => ({ ok: true as const, text: "ok" });
  const act = Object.assign(run, { newRequest() {}, confirmedWindow() {} }) as unknown as AgentActRunner;
  const perm = Object.assign(async () => ({ ok: true as const, text: "ok" }), { windowToClose() {} }) as unknown as AgentPermRunner;
  const slots: AgentSlots = appSlots({ read: run, act, perm, more: run, commands });
  return composeRunner(slots).offered;
}

/** agentVoice's narrowing: the router's groups when it can tell, every offered tool when it can't. */
const narrowed = (offered: readonly string[], route: readonly string[] | null): readonly string[] =>
  route === null ? offered : offered.filter((name) => name === "answer" || route.includes(name));

/** The first ask's body, exactly as the brain builds it inside the loop. */
async function firstBody(say: string, offered: readonly string[]): Promise<Anthropic.MessageCreateParamsNonStreaming> {
  const bodies: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const messages: ClaudeMessagesPort = {
    create: async (body) => {
      bodies.push(JSON.parse(JSON.stringify(body)) as Anthropic.MessageCreateParamsNonStreaming);
      const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
      return { id: "msg", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "ok", citations: null }], stop_reason: "end_turn", stop_sequence: null, usage } as unknown as Anthropic.Message;
    },
  };
  const quiet = { info() {}, warn() {}, error() {} };
  const brain = new ClaudeToolBrain({ messages, model: "claude-haiku-5-5", timeoutMs: 30_000, log: quiet, now: () => 0, spent: () => {} });
  await runAgent({ say, context: "Screens: 2", offered: narrowed(offered, routeTools(say)) }, { brain, run: async () => ({ ok: true, text: "ok" }), confirm: async () => false, log: quiet, now: () => 0 });
  return bodies[0]!;
}

/** Long, rambling phrases, several tasks each, the way Andrei talks to it (150-350 characters). */
const PHRASES = [
  "okay so can you open my downloads folder and find the pdf I downloaded yesterday about the tax thing and then move it into documents and also turn the volume down a bit because it's way too loud right now",
  "hey can you check how much space is left on my disk and if it's low find the biggest installers in downloads and delete the old ones, and then tell me what time it is and set a timer for twenty minutes",
  "so I want you to open chrome and go to youtube and search for lofi beats and play the first video, and also make the screen a bit dimmer and switch to dark mode because my eyes really hurt tonight",
  "can you look at what's on my screen right now and tell me what this error says, and then copy it to the clipboard and write it down in a note called bug from today so I don't forget it later",
  "alright take a screenshot of my second monitor, then minimize everything except notepad, snap notepad to the left half and type hello world in it and press enter, then save the file to my desktop",
  "please find the essay I wrote last week about climate change, read it and summarize it for me, then zip the whole school folder and rename the zip to final submission and copy it to my desktop",
  "I'm going to sleep soon so can you pause the music, set a reminder for seven thirty to call mom, lock the pc after that, and actually first check if my battery is charging and whether wifi is connected",
  "open the bluetooth settings page and also the windows update one, then tell me which apps are running and using the most memory because the pc is super slow, and close the ones I don't need like spotify",
  "um so basically I need to make a new folder in documents called project notes and move all the receipts from downloads into it, then delete the duplicate photos on the desktop and clear the clipboard",
  "go to the github site in chrome and look up the jev launcher repo, scroll down to the readme and read me what it says about voice control, then skip to the next track on spotify and turn it up louder",
  "can you run a powershell command to list all the files bigger than a gig in my downloads, and then open that folder for me, and also restart the computer after it's done but only if nothing is playing",
  "what's on the page I'm looking at, can you click the sign in button and type my username and then switch to the other tab and close the window that says untitled, I don't need it anymore thanks",
  "hmm I'm not really sure what I want honestly, maybe just tell me something interesting about the weather or how my day might go, or anything at all really that could cheer me up a little bit right now",
];

describe("Claude brain requests stay within the API's documented limits", () => {
  it("the phrases are long and rambling, and between them reach many tools and the all-tools route", () => {
    for (const say of PHRASES) expect(say.length, say).toBeGreaterThanOrEqual(150);
    for (const say of PHRASES) expect(say.length, say).toBeLessThanOrEqual(350);
    expect(PHRASES.some((say) => routeTools(say) === null)).toBe(true);
  });

  for (const commands of [false, true]) {
    it(`builds a first ask within the limits for every long phrase (commands ${commands ? "on" : "off"})`, async () => {
      const offered = appOffered(commands);
      for (const say of PHRASES) {
        const body = await firstBody(say, offered);
        expect(body.tools!.length, say).toBe(narrowed(offered, routeTools(say)).length);
        expect(limitProblems(body.tools!), say).toEqual([]);
      }
    });
  }

  it("keeps strict tool use for a request whose tools fit the limits, and never drops a tool", async () => {
    const say = "how much disk space is free";
    const body = await firstBody(say, appOffered(false));
    expect(body.tools!.length).toBeLessThanOrEqual(LIMITS.strictTools);
    expect(body.tools!.every((t) => "strict" in t && t.strict === true)).toBe(true);
    const all = await firstBody(PHRASES.find((p) => routeTools(p) === null)!, appOffered(true));
    expect(all.tools!.map((t) => (t as Anthropic.Tool).name)).toEqual(TOOLS.map((t) => t.name));
  });

  it("stays within the limits for every set of tool groups the router can pick, and for all tools", () => {
    const groups = Object.keys(TOOL_GROUPS) as ToolGroup[];
    const seen = new Set<string>();
    for (const commands of [false, true]) {
      const offered = appOffered(commands);
      const routes: (readonly string[] | null)[] = [null];
      for (let mask = 1; mask < 1 << groups.length; mask += 1) routes.push(groups.filter((_, i) => mask & (1 << i)).flatMap((g) => TOOL_GROUPS[g]));
      for (const route of routes) {
        const names = narrowed(offered, route);
        const key = names.join(",");
        if (seen.has(key)) continue;
        seen.add(key);
        const tools = toClaudeTools(TOOLS.filter((t) => names.includes(t.name)));
        expect(limitProblems(tools), key).toEqual([]);
      }
    }
    expect(seen.size).toBeGreaterThan(100);
  }, EVERY_ROUTE_TIMEOUT_MS);
});
