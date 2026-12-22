// The OpenNotch bridge: a tiny HTTP server on 127.0.0.1 that takes one spoken command as a WAV and runs it as if it
// had been said into the PC's microphone. Contract: pocketnotch-jev-contract.md ("jev-launcher side"). Off unless the
// config has bridgeEnabled. Every request needs the bearer token written to <appDataDir>/bridge.json at start (deleted at
// stop), so another program on this PC can't drive the launcher. No CORS headers at all: a web page can't call it.
//
// No electron imports: main passes the real parts, tests pass fakes. The token is never logged.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { SAMPLE_RATE } from "../core/voice";
import type { Logger } from "../core/log";
import { parseWav, WavError } from "../core/wav";
import type { InjectResult } from "./voiceController";

/** The request body limit and the longest clip, from the contract. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_CLIP_SECONDS = 30;
/** A client that announces too much is told 413 at once; what it still sends is thrown away, up to this much. */
const MAX_DRAIN_BYTES = 8 * 1024 * 1024;
const TOKEN_BYTES = 32;
/** How long a client may take to send its request. */
const REQUEST_TIMEOUT_MS = 15_000;
const LOOPBACK_HOST = "127.0.0.1";
/** POST /v1/text: a tapped answer from the phone's card (#29). Only the words a person could say to answer one, with
 *  the question it answers (expect, <= MAX_EXPECT_CHARS): the body holds that question too. */
const MAX_TEXT_BODY_BYTES = 16 * 1024;
const MAX_EXPECT_CHARS = 4000;
const TAP_ANSWER = /^(confirm|no|stop|[1-9])$/;
export const BRIDGE_FILE = "bridge.json";

export interface BridgeDeps {
  log: Logger;
  /** The app data folder: bridge.json goes here. */
  dir: string;
  /** 0 picks a free port (tests); the file always holds the port actually used. */
  port: number;
  voiceOn(): boolean;
  speechReady(): boolean;
  /** Called for a command that arrives while the model is missing: starts another try, and says why in plain words. */
  speechWait?(): string;
  /** The last download try failed and none is running. */
  speechFailed?(): boolean;
  /** VoiceController.inject, of whichever controller main picks. */
  inject(samples: Float32Array): Promise<InjectResult>;
  /** VoiceController.injectText: a tapped answer from the phone (only TAP_ANSWER words reach it), used only while
   *  `expect` (the question the card showed) is still the open one. */
  injectText(text: string, expect: string): Promise<InjectResult>;
  /** VoiceController.stopCheck: all a second (or early) spoken command can do. null: it is not a stop. */
  stopCheck(samples: Float32Array): Promise<InjectResult | null>;
  /** VoiceController.stopTap: the same for a tapped "stop". */
  stopTap(): InjectResult;
  /** Errors shown to the caller never carry the user's profile path. */
  scrub(text: string): string;
  /** Test seams. */
  token?(): string;
  remoteAddress?(req: IncomingMessage): string | undefined;
}

/** 127.0.0.1, ::1 and the IPv4-mapped form of 127.0.0.1. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const a = address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address;
  return a === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}

/** Compares in constant time whatever the lengths: both sides are hashed to the same size first. */
function sameSecret(given: string, expected: string): boolean {
  const digest = (s: string): Buffer => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

function sendJson(res: ServerResponse, status: number, body: unknown, close = false): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    ...(close ? { Connection: "close" } : {}),
  });
  res.end(text);
}

class TooBig extends Error {}

/** The whole body, or TooBig past `max` (what is left is then discarded, not buffered). */
function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (over) {
        if (size > MAX_DRAIN_BYTES) req.destroy();
        return;
      }
      if (size > max) {
        over = true;
        chunks.length = 0;
        reject(new TooBig());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export class Bridge {
  private server: Server | null = null;
  private token = "";
  private running = false;

  constructor(private readonly deps: BridgeDeps) {}

  /** The port in use once started. */
  get port(): number {
    const address = this.server?.address();
    return address && typeof address === "object" ? address.port : 0;
  }

  /** Listens on 127.0.0.1, then writes bridge.json. Rejects (and leaves no file) when the port can't be had. */
  async start(): Promise<void> {
    if (this.server) return;
    this.token = this.deps.token ? this.deps.token() : randomBytes(TOKEN_BYTES).toString("hex");
    const server = createServer((req, res) => void this.handle(req, res));
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.deps.port, LOOPBACK_HOST, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", (err) => this.deps.log.error("bridge_error", { error: this.deps.scrub(String(err)) }));
    this.server = server;
    try {
      mkdirSync(this.deps.dir, { recursive: true });
      writeFileSync(this.file, JSON.stringify({ port: (server.address() as AddressInfo).port, token: this.token }), { mode: 0o600 });
    } catch (err) {
      await this.stop();
      throw err;
    }
    this.deps.log.info("bridge_started", { port: this.port });
  }

  /** Closes the server and deletes bridge.json. Safe when not started. */
  async stop(): Promise<void> {
    rmSync(this.file, { force: true });
    const server = this.server;
    this.server = null;
    this.token = "";
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    this.deps.log.info("bridge_stopped", {});
  }

  private get file(): string {
    return path.join(this.deps.dir, BRIDGE_FILE);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await this.route(req, res);
    } catch (err) {
      this.deps.log.error("bridge_request_failed", { error: this.deps.scrub(String(err)) });
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" }, true);
      else res.end();
    }
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const remote = this.deps.remoteAddress ? this.deps.remoteAddress(req) : req.socket.remoteAddress;
    if (!isLoopbackAddress(remote)) return sendJson(res, 403, { error: "loopback only" }, true);
    const auth = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "");
    if (!auth || !sameSecret(auth[1]!, this.token)) return sendJson(res, 401, { error: "missing or wrong token" }, true);
    const pathname = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && pathname === "/v1/health") {
      const failed = this.deps.speechFailed?.() ? { speechFailed: true } : {};
      return sendJson(res, 200, { ok: true, voiceOn: this.deps.voiceOn(), speechReady: this.deps.speechReady(), ...failed });
    }
    if (req.method === "POST" && pathname === "/v1/utterance") return this.utterance(req, res);
    if (req.method === "POST" && pathname === "/v1/text") return this.text(req, res);
    sendJson(res, 404, { error: "not found" }, true);
  }

  private async utterance(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (type !== "audio/wav") return sendJson(res, 400, { error: "Content-Type must be audio/wav" }, true);
    let samples: Float32Array;
    try {
      samples = parseWav(await readBody(req, MAX_BODY_BYTES));
    } catch (err) {
      if (err instanceof TooBig) return sendJson(res, 413, { error: "body over 2 MB" }); // the rest is still being read and dropped, so the connection stays open
      if (err instanceof WavError) return sendJson(res, 400, { error: err.message }, true);
      throw err;
    }
    if (samples.length === 0) return sendJson(res, 400, { error: "the WAV has no audio" });
    if (samples.length > MAX_CLIP_SECONDS * SAMPLE_RATE) return sendJson(res, 400, { error: `longer than ${MAX_CLIP_SECONDS} s` });
    if (!this.deps.speechReady()) return sendJson(res, 503, { error: this.deps.speechWait?.() ?? "the speech model is not ready" });
    return this.run(req, res, () => this.deps.inject(samples), () => this.deps.stopCheck(samples));
  }

  /** {"text": "confirm" | "no" | "stop" | "1".."9", "expect": "<the question>"}: run as if that word was said, while
   *  that question is still open (VoiceController checks). Anything else is a 400. */
  private async text(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (type !== "application/json") return sendJson(res, 400, { error: "Content-Type must be application/json" }, true);
    let body: { text?: unknown; expect?: unknown } | null;
    try {
      body = JSON.parse((await readBody(req, MAX_TEXT_BODY_BYTES)).toString("utf8")) as { text?: unknown; expect?: unknown } | null;
    } catch (err) {
      if (err instanceof TooBig) return sendJson(res, 413, { error: "body over 16 KB" });
      if (err instanceof SyntaxError) return sendJson(res, 400, { error: "not JSON" }, true);
      throw err;
    }
    const text = body?.text;
    const expect = body?.expect;
    if (typeof text !== "string" || !TAP_ANSWER.test(text)) return sendJson(res, 400, { error: "text must be confirm, no, stop or 1-9" });
    if (typeof expect !== "string" || !expect.trim() || expect.length > MAX_EXPECT_CHARS) {
      return sendJson(res, 400, { error: "expect must be the question the answer is for" });
    }
    return this.run(req, res, () => this.deps.injectText(text, expect), async () => (text === "stop" ? this.deps.stopTap() : null));
  }

  /**
   * One command at a time; the answer is {heard, replies, ok}. While one runs, or for a request the page marked
   * "?early=1" because it has one running, only `stop` is tried: it never runs a command.
   */
  private async run(req: IncomingMessage, res: ServerResponse, inject: () => Promise<InjectResult>, stop: () => Promise<InjectResult | null>): Promise<void> {
    const early = this.running || new URLSearchParams((req.url ?? "").split("?")[1]).get("early") === "1";
    // Claimed in the same turn as the caller's checks, before the first await: two requests can't both pass.
    if (!early) this.running = true;
    try {
      const result = early ? await stop() : await inject();
      if (!result) return sendJson(res, 409, { error: "another utterance is still running" });
      sendJson(res, 200, { heard: result.heard, replies: result.replies.map((r) => this.deps.scrub(r)), ok: result.ok, ...(result.stop ? { stop: result.stop } : {}) });
    } catch (err) {
      this.deps.log.error("bridge_inject_failed", { error: this.deps.scrub(String(err)) });
      sendJson(res, 200, { heard: "", replies: ["Something went wrong running that."], ok: false });
    } finally {
      if (!early) this.running = false;
    }
  }
}
