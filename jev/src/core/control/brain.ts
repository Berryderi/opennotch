import type { Logger } from "../log";

/** Everything the planner and the grounding step need from a language model: one question in, parsed JSON out. */
export interface Brain {
  ask(req: { system: string; user: string; schema: object; maxTokens: number }): Promise<unknown>; // parsed JSON; rejects on failure
}

export type BrainStatus =
  | { ok: true; model: string }
  | { ok: false; reason: "off" | "unreachable" | "model_missing" | "not_local" };

/** Why a call failed. Fixed codes only: a reply or a prompt never ends up in an error message. */
export type BrainErrorCode = "unreachable" | "timeout" | "http" | "bad_reply" | "model_missing" | "not_local";

export class BrainError extends Error {
  constructor(readonly code: BrainErrorCode) {
    super(`brain: ${code}`);
    this.name = "BrainError";
  }
}

/** How long Ollama keeps the model in memory after a request; the mode unloads it explicitly when it turns off. */
export const KEEP_ALIVE = "10m";
/** Enough for a six-step plan and its prompt; keeps the model's memory use (and so VRAM) small. */
const CONTEXT_TOKENS = 4096;
/** A configured or installed name containing this means a hosted model, which would send the user's words off the PC. */
const CLOUD_MARK = "cloud";
const MIN_PORT = 1;
const MAX_PORT = 65_535;
const LOOPBACK = "127.0.0.1";
/** The only three endpoints the app talks to. */
const ENDPOINTS = ["chat", "tags", "generate"] as const;

/**
 * Exactly `http://127.0.0.1:<port>/api/{chat,tags,generate}`, by string equality. Parsing the URL first would
 * normalise away differences (a leading-zero port, an encoded or dotted path, letter case) and let a spelling
 * through that was not the one we meant; comparing the text cannot be talked into anything.
 */
export function ollamaUrlAllowed(url: string, port: number): boolean {
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) return false;
  return ENDPOINTS.some((endpoint) => url === `http://${LOOPBACK}:${port}/api/${endpoint}`);
}

export interface OllamaBrainDeps {
  port: number;
  model: string;
  /** The guarded fetch from main: it refuses any URL `ollamaUrlAllowed` does not accept. */
  fetch: typeof fetch;
  timeoutMs: number;
  log: Logger;
  now: () => number;
  /**
   * The context size for every call, warm-up included. Absent: CONTEXT_TOKENS. The PC agent needs
   * AGENT_CONTEXT_TOKENS, and Ollama reloads the model whenever the size changes between calls (measured 2026-11-12:
   * 4-6 s per switch), so with the agent on every call uses it.
   */
  contextTokens?: number;
}

interface TagEntry {
  name: string;
  model?: string;
  remote_host?: unknown;
  remote_model?: unknown;
}

/** Local-only client of Ollama's HTTP API on loopback. */
export class OllamaBrain implements Brain {
  /** Set once the installed model has been seen to be present and local; a failure is not remembered, so a later try re-checks. */
  private verified = false;

  constructor(private readonly deps: OllamaBrainDeps) {}

  /** Whether the Ollama on this port has the configured model and it runs on this PC. Never throws. */
  async status(): Promise<BrainStatus> {
    const { model } = this.deps;
    if (nameIsCloud(model)) return { ok: false, reason: "not_local" };
    let tags: unknown;
    try {
      tags = await this.request("GET", "tags", null);
    } catch {
      return { ok: false, reason: "unreachable" };
    }
    const entries = tagEntries(tags);
    if (!entries) return { ok: false, reason: "unreachable" };
    const entry = entries.find((e) => sameModel(e, model));
    if (!entry) return { ok: false, reason: "model_missing" };
    if (entry.remote_host !== undefined || entry.remote_model !== undefined || nameIsCloud(entry.name)) {
      return { ok: false, reason: "not_local" };
    }
    return { ok: true, model };
  }

  /** Loads the model into memory so the first real question is fast. Rejects on failure; the caller carries on without it. */
  async warm(): Promise<void> {
    this.refuseCloudName();
    // At the questions' own size: without one Ollama loads at its default (40,960 for qwen3:8b, 5.3 GB of it on the
    // CPU) and the first question reloads the model (measured 2026-11-13: 14.2 s warm-up, then 5.5 s on the first question).
    await this.request("POST", "generate", { model: this.deps.model, prompt: "", stream: false, keep_alive: KEEP_ALIVE, options: { num_ctx: this.deps.contextTokens ?? CONTEXT_TOKENS } });
  }

  /** Frees the model's memory (about 5 GB of VRAM). Rejects on failure. */
  async unload(): Promise<void> {
    this.refuseCloudName();
    await this.request("POST", "generate", { model: this.deps.model, prompt: "", stream: false, keep_alive: 0 });
  }

  async ask(req: { system: string; user: string; schema: object; maxTokens: number }): Promise<unknown> {
    const started = this.deps.now();
    try {
      await this.ensureLocalModel();
      const reply = await this.request("POST", "chat", {
        model: this.deps.model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        stream: false,
        think: false,
        format: req.schema,
        options: { temperature: 0, num_ctx: this.deps.contextTokens ?? CONTEXT_TOKENS, num_predict: req.maxTokens },
        keep_alive: KEEP_ALIVE,
      });
      const answer = parseAnswer(reply);
      this.deps.log.info("brain_ask", {
        ms: this.deps.now() - started,
        promptTokens: tokenCount(reply, "prompt_eval_count"),
        outputTokens: tokenCount(reply, "eval_count"),
      });
      return answer;
    } catch (err) {
      const code = err instanceof BrainError ? err.code : "unreachable";
      this.deps.log.warn("brain_failed", { code, ms: this.deps.now() - started });
      throw err instanceof BrainError ? err : new BrainError(code);
    }
  }

  private refuseCloudName(): void {
    if (nameIsCloud(this.deps.model)) throw new BrainError("not_local");
  }

  /** The model list is read before the first question (spec: refuse a missing or hosted model). */
  private async ensureLocalModel(): Promise<void> {
    if (this.verified) return;
    const status = await this.status();
    if (!status.ok) {
      throw new BrainError(status.reason === "off" ? "unreachable" : status.reason);
    }
    this.verified = true;
  }

  private request(method: "GET" | "POST", endpoint: (typeof ENDPOINTS)[number], body: object | null): Promise<unknown> {
    return ollamaRequest(this.deps, method, endpoint, body);
  }
}

/** One JSON request to loopback Ollama with a deadline that covers connecting and reading the body. Shared by every
 * Ollama client in the app so the no-redirect and timeout rules live in one place. */
export async function ollamaRequest(
  deps: Pick<OllamaBrainDeps, "port" | "fetch" | "timeoutMs">,
  method: "GET" | "POST",
  endpoint: (typeof ENDPOINTS)[number],
  body: object | null,
): Promise<unknown> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deps.timeoutMs);
  try {
    const res = await deps.fetch(`http://${LOOPBACK}:${deps.port}/api/${endpoint}`, {
      method,
      signal: controller.signal,
      // The URL check covers only the first address: a redirect would re-send the body (what was said, or the
      // names on screen) wherever the listener on this port points. Nothing leaves the PC, so none is followed.
      redirect: "error",
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new BrainError("http");
    try {
      return (await res.json()) as unknown;
    } catch (err) {
      if (timedOut) throw err;
      throw new BrainError("bad_reply");
    }
  } catch (err) {
    if (err instanceof BrainError) throw err;
    throw new BrainError(timedOut ? "timeout" : "unreachable");
  } finally {
    clearTimeout(timer);
  }
}

function nameIsCloud(name: string): boolean {
  return name.toLowerCase().includes(CLOUD_MARK);
}

/** "qwen3" means "qwen3:latest", as Ollama itself resolves it. */
function sameModel(entry: TagEntry, wanted: string): boolean {
  const want = wanted.includes(":") ? wanted : `${wanted}:latest`;
  return entry.name === want || entry.model === want || entry.name === wanted;
}

function tagEntries(raw: unknown): TagEntry[] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const models = (raw as { models?: unknown }).models;
  if (!Array.isArray(models)) return null;
  return models.filter(
    (m): m is TagEntry => typeof m === "object" && m !== null && typeof (m as { name?: unknown }).name === "string",
  );
}

function parseAnswer(reply: unknown): unknown {
  const content = (reply as { message?: { content?: unknown } } | null)?.message?.content;
  if (typeof content !== "string" || content.trim() === "") throw new BrainError("bad_reply");
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new BrainError("bad_reply");
  }
}

function tokenCount(reply: unknown, key: "prompt_eval_count" | "eval_count"): number {
  const n = (reply as Record<string, unknown> | null)?.[key];
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}
