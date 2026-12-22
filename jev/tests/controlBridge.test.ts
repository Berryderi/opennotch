import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Bridge, BRIDGE_FILE, isLoopbackAddress, type BridgeDeps } from "../src/control/bridge";
import type { InjectResult } from "../src/control/voiceController";
import type { Logger } from "../src/core/log";
import { SAMPLE_RATE } from "../src/core/voice";
import { parseWav } from "../src/core/wav";

const TOKEN = "test-token-not-a-real-secret";
const MB = 1024 * 1024;
const PCM_BYTES = 2;

/** A RIFF WAV: PCM 16-bit, `channels`, `rate`, `ms` of a quiet tone. */
function wav(opts: { ms?: number; rate?: number; channels?: number; bits?: number; dataBytes?: number } = {}): Buffer {
  const { rate = SAMPLE_RATE, channels = 1, bits = 16 } = opts;
  const dataBytes = opts.dataBytes ?? Math.round(((opts.ms ?? 500) / 1000) * rate) * PCM_BYTES * channels;
  const b = Buffer.alloc(44 + dataBytes);
  b.write("RIFF", 0, "ascii");
  b.writeUInt32LE(36 + dataBytes, 4);
  b.write("WAVE", 8, "ascii");
  b.write("fmt ", 12, "ascii");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE((rate * channels * bits) / 8, 28);
  b.writeUInt16LE((channels * bits) / 8, 32);
  b.writeUInt16LE(bits, 34);
  b.write("data", 36, "ascii");
  b.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < dataBytes / PCM_BYTES; i++) b.writeInt16LE(i % 2 === 0 ? 1000 : -1000, 44 + i * PCM_BYTES);
  return b;
}

const quietLog: Logger = { info: () => {}, warn: () => {}, error: () => {} };

interface Rig {
  bridge: Bridge;
  dir: string;
  injected: Float32Array[];
  texts: string[];
  expects: string[];
  logged: string[];
  state: { speechReady: boolean; voiceOn: boolean; remote: string | undefined; inject: (s: Float32Array) => Promise<InjectResult>; stop: InjectResult | null };
  /** Which stop-only paths were taken, in order. */
  stops: string[];
  call(path: string, init?: { method?: string; body?: Buffer | string; token?: string | null; type?: string | null }): Promise<{ status: number; json: any; headers: Headers }>;
}

let rigs: Rig[] = [];
afterEach(async () => {
  for (const r of rigs) {
    await r.bridge.stop();
    rmSync(r.dir, { recursive: true, force: true });
  }
  rigs = [];
});

async function makeRig(over: Partial<BridgeDeps> = {}): Promise<Rig> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jev-bridge-"));
  const injected: Float32Array[] = [];
  const texts: string[] = [];
  const expects: string[] = [];
  const logged: string[] = [];
  const stops: string[] = [];
  const state: Rig["state"] = {
    stop: null,
    speechReady: true,
    voiceOn: false,
    remote: "127.0.0.1",
    inject: async (samples) => (injected.push(samples), { heard: "open notepad", replies: ["Opening notepad"], ok: true }),
  };
  const bridge = new Bridge({
    log: { info: (e, d) => void logged.push(JSON.stringify([e, d])), warn: () => {}, error: (e, d) => void logged.push(JSON.stringify([e, d])) },
    dir,
    port: 0,
    voiceOn: () => state.voiceOn,
    speechReady: () => state.speechReady,
    inject: (samples) => state.inject(samples),
    injectText: async (text, expect) => (texts.push(text), expects.push(expect), { heard: text, replies: ["Done: Close “Calculator”"], ok: true }),
    scrub: (t) => t.replaceAll("C:\\Users\\casey", "<profile>"),
    scrubReply: (t) => t.replaceAll("C:\\Users\\casey", "<profile>"),
    stopCheck: async () => (stops.push("voice"), state.stop),
    stopTap: () => (stops.push("tap"), { heard: "stop", replies: ["Stopped"], ok: true }),
    token: () => TOKEN,
    remoteAddress: () => state.remote,
    ...over,
  });
  await bridge.start();
  const rig: Rig = {
    bridge,
    dir,
    injected,
    texts,
    expects,
    logged,
    stops,
    state,
    async call(p, init = {}) {
      const headers: Record<string, string> = {};
      if (init.token !== null) headers.Authorization = `Bearer ${init.token ?? TOKEN}`;
      if (init.type !== null && init.method === "POST") headers["Content-Type"] = init.type ?? "audio/wav";
      const res = await fetch(`http://127.0.0.1:${bridge.port}${p}`, { method: init.method ?? "GET", headers, body: init.body as BodyInit | undefined });
      return { status: res.status, json: await res.json(), headers: res.headers };
    },
  };
  rigs.push(rig);
  return rig;
}

describe("bridge: who may call", () => {
  it("answers 401 with no token and with a wrong one, and never runs anything", async () => {
    const r = await makeRig();
    expect((await r.call("/v1/health", { token: null })).status).toBe(401);
    expect((await r.call("/v1/health", { token: "wrong" })).status).toBe(401);
    expect((await r.call("/v1/health", { token: TOKEN + "x" })).status).toBe(401);
    expect((await r.call("/v1/utterance", { method: "POST", body: wav(), token: "wrong" })).status).toBe(401);
    expect(r.injected).toEqual([]);
  });

  it("answers 403 when the caller is not on loopback, even with the right token", async () => {
    const r = await makeRig();
    r.state.remote = "192.168.1.20";
    expect((await r.call("/v1/health")).status).toBe(403);
    expect((await r.call("/v1/utterance", { method: "POST", body: wav() })).status).toBe(403);
    expect(r.injected).toEqual([]);
  });

  it("knows loopback addresses", () => {
    for (const a of ["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1"]) expect(isLoopbackAddress(a), a).toBe(true);
    for (const a of ["192.168.1.2", "10.0.0.1", "::ffff:10.0.0.1", "8.8.8.8", "", undefined]) expect(isLoopbackAddress(a), String(a)).toBe(false);
  });

  it("listens on 127.0.0.1 only", async () => {
    const r = await makeRig();
    const address = (r.bridge as unknown as { server: { address(): { address: string } } }).server.address();
    expect(address.address).toBe("127.0.0.1");
  });

  it("sends no CORS headers", async () => {
    const r = await makeRig();
    const ok = await r.call("/v1/health");
    const denied = await r.call("/v1/health", { token: null });
    for (const res of [ok, denied]) expect([...res.headers.keys()].filter((k) => k.startsWith("access-control"))).toEqual([]);
  });
});

describe("bridge: routes", () => {
  it("GET /v1/health reports voice and speech state", async () => {
    const r = await makeRig();
    expect(await r.call("/v1/health")).toMatchObject({ status: 200, json: { ok: true, voiceOn: false, speechReady: true } });
    r.state.voiceOn = true;
    r.state.speechReady = false;
    expect((await r.call("/v1/health")).json).toEqual({ ok: true, voiceOn: true, speechReady: false });
  });

  it("404s an unknown route and a known route with the wrong method", async () => {
    const r = await makeRig();
    expect((await r.call("/v1/nope")).status).toBe(404);
    expect((await r.call("/")).status).toBe(404);
    expect((await r.call("/v1/utterance")).status).toBe(404);
    expect((await r.call("/v1/health", { method: "POST", body: "" })).status).toBe(404);
  });
});

describe("bridge: POST /v1/text (a tapped answer from the phone, #29)", () => {
  const ASK = "Close the window of the Store app “Calculator”. Say confirm, or no";
  const tap = (r: Rig, body: unknown, type = "application/json") => r.call("/v1/text", { method: "POST", body: JSON.stringify(body), type });

  it("runs confirm, no, stop and a choice number with the question they answer, and returns heard, replies and ok", async () => {
    const r = await makeRig();
    for (const text of ["confirm", "no", "stop", "1", "9"]) {
      const res = await tap(r, { text, expect: ASK });
      expect(res).toMatchObject({ status: 200, json: { heard: text, replies: ["Done: Close “Calculator”"], ok: true } });
    }
    expect(r.texts).toEqual(["confirm", "no", "stop", "1", "9"]);
    expect(r.expects).toEqual([ASK, ASK, ASK, ASK, ASK]);
    expect(r.injected).toEqual([]);
  });

  it("400s any other text, a missing or empty question, junk and a wrong content type; 413s a big body; never runs them", async () => {
    const r = await makeRig();
    for (const text of ["delete everything", "Confirm", " confirm", "0", "10", "", 5, null]) {
      expect((await tap(r, { text, expect: ASK })).status, String(text)).toBe(400);
    }
    expect((await tap(r, { text: "confirm" })).status, "no expect").toBe(400);
    expect((await tap(r, { text: "confirm", expect: "  " })).status, "empty expect").toBe(400);
    expect((await tap(r, { text: "confirm", expect: 7 })).status, "expect not a string").toBe(400);
    expect((await tap(r, { text: "confirm", expect: "x".repeat(4001) })).status, "expect too long").toBe(400);
    expect((await r.call("/v1/text", { method: "POST", body: "not json", type: "application/json" })).status).toBe(400);
    expect((await tap(r, { text: "confirm", expect: ASK }, "text/plain")).status).toBe(400);
    expect((await tap(r, { text: "confirm", expect: ASK, pad: "x".repeat(17_000) })).status).toBe(413);
    expect((await r.call("/v1/text", { method: "POST", body: JSON.stringify({ text: "confirm", expect: ASK }), type: "application/json", token: "wrong" })).status).toBe(401);
    expect(r.texts).toEqual([]);
  });

  it("409s while a spoken command is still running", async () => {
    const r = await makeRig();
    let release: (v: InjectResult) => void = () => {};
    let started = false;
    r.state.inject = () => new Promise<InjectResult>((resolve) => ((started = true), (release = resolve)));
    const first = r.call("/v1/utterance", { method: "POST", body: wav() });
    await waitFor(() => started);
    expect((await tap(r, { text: "confirm", expect: ASK })).status).toBe(409);
    release({ heard: "one", replies: [], ok: true });
    expect((await first).status).toBe(200);
    expect(r.texts).toEqual([]);
  });
});

describe("bridge: POST /v1/utterance", () => {
  it("decodes the WAV, runs inject and returns heard, replies and ok", async () => {
    const r = await makeRig();
    const res = await r.call("/v1/utterance", { method: "POST", body: wav({ ms: 500 }) });
    expect(res).toMatchObject({ status: 200, json: { heard: "open notepad", replies: ["Opening notepad"], ok: true } });
    expect(r.injected).toHaveLength(1);
    expect(r.injected[0]).toBeInstanceOf(Float32Array);
    expect(r.injected[0]!.length).toBe(SAMPLE_RATE / 2);
    expect(r.injected[0]![0]).toBeCloseTo(1000 / 32768);
  });

  it("accepts a content type with parameters", async () => {
    const r = await makeRig();
    expect((await r.call("/v1/utterance", { method: "POST", body: wav(), type: "audio/wav; charset=binary" })).status).toBe(200);
  });

  it("400s a wrong sample rate, stereo, 8-bit, junk and a cut-off file", async () => {
    const r = await makeRig();
    const bad: Record<string, Buffer> = {
      "44.1 kHz": wav({ rate: 44_100 }),
      stereo: wav({ channels: 2 }),
      "8-bit": wav({ bits: 8 }),
      junk: Buffer.from("this is not a wav file at all"),
      empty: Buffer.alloc(0),
      "cut off": wav({ ms: 500 }).subarray(0, 1000),
      "no audio": wav({ dataBytes: 0 }),
    };
    for (const [name, body] of Object.entries(bad)) {
      const res = await r.call("/v1/utterance", { method: "POST", body });
      expect(res.status, name).toBe(400);
      expect(res.json.error, name).toEqual(expect.any(String));
    }
    expect(r.injected).toEqual([]);
  });

  it("400s a wrong content type and a clip over 30 s", async () => {
    const r = await makeRig();
    expect((await r.call("/v1/utterance", { method: "POST", body: wav(), type: "application/json" })).status).toBe(400);
    expect((await r.call("/v1/utterance", { method: "POST", body: wav(), type: null })).status).toBe(400);
    expect((await r.call("/v1/utterance", { method: "POST", body: wav({ ms: 31_000 }) })).status).toBe(400);
    expect((await r.call("/v1/utterance", { method: "POST", body: wav({ ms: 30_000 }) })).status).toBe(200);
  });

  it("413s a body over 2 MB", async () => {
    const r = await makeRig();
    const res = await r.call("/v1/utterance", { method: "POST", body: Buffer.alloc(2 * MB + 1000) });
    expect(res.status).toBe(413);
    expect(r.injected).toEqual([]);
    // The server is still fine afterwards.
    expect((await r.call("/v1/health")).status).toBe(200);
  });

  it("503s while the speech model is not ready", async () => {
    const r = await makeRig();
    r.state.speechReady = false;
    expect((await r.call("/v1/utterance", { method: "POST", body: wav() })).status).toBe(503);
    expect(r.injected).toEqual([]);
  });

  it("says why in plain words while the model is missing, and health carries a failed download", async () => {
    let asked = 0;
    const r = await makeRig({ speechWait: () => (asked++, "I'm still downloading my speech model."), speechFailed: () => true });
    r.state.speechReady = false;
    expect((await r.call("/v1/utterance", { method: "POST", body: wav() })).json).toEqual({ error: "I'm still downloading my speech model." });
    expect(asked).toBe(1);
    expect((await r.call("/v1/health")).json).toEqual({ ok: true, voiceOn: false, speechReady: false, speechFailed: true });
  });

  it("409s a second utterance while one is running, then takes the next once it is done", async () => {
    const r = await makeRig();
    let release: (v: InjectResult) => void = () => {};
    let started = false;
    r.state.inject = () => new Promise<InjectResult>((resolve) => ((started = true), (release = resolve)));
    const first = r.call("/v1/utterance", { method: "POST", body: wav() });
    await waitFor(() => started);
    const second = await r.call("/v1/utterance", { method: "POST", body: wav() });
    expect(second.status).toBe(409);
    release({ heard: "one", replies: [], ok: true });
    expect((await first).status).toBe(200);
    r.state.inject = async () => ({ heard: "two", replies: [], ok: true });
    expect((await r.call("/v1/utterance", { method: "POST", body: wav() })).json.heard).toBe("two");
  });

  it("while one runs, a second request can only be a stop, and passes the same checks first", async () => {
    const r = await makeRig();
    let release: (v: InjectResult) => void = () => {};
    let started = 0;
    r.state.inject = () => new Promise<InjectResult>((resolve) => ((started += 1), (release = resolve)));
    const first = r.call("/v1/utterance", { method: "POST", body: wav() });
    await waitFor(() => started === 1);
    for (const token of [null, "wrong"]) {
      expect((await r.call("/v1/utterance", { method: "POST", body: wav(), token })).status).toBe(401);
    }
    r.state.remote = "192.168.1.9";
    expect((await r.call("/v1/utterance", { method: "POST", body: wav() })).status).toBe(403);
    r.state.remote = "127.0.0.1";
    expect(r.stops).toEqual([]);
    expect((await r.call("/v1/utterance", { method: "POST", body: wav() })).status).toBe(409);
    r.state.stop = { heard: "stop", replies: ["Stopped"], ok: true, stop: "stopped" };
    // The page drops what waits only for "stopped", so what the stop did has to get through.
    expect((await r.call("/v1/utterance", { method: "POST", body: wav() })).json).toEqual({ heard: "stop", replies: ["Stopped"], ok: true, stop: "stopped" });
    const tap = (text: string) => r.call("/v1/text", { method: "POST", type: "application/json", body: JSON.stringify({ text, expect: "Delete it? Say confirm, or stop" }) });
    expect((await tap("confirm")).status).toBe(409);
    expect((await tap("stop")).json.replies).toEqual(["Stopped"]);
    expect(r.stops).toEqual(["voice", "voice", "tap"]);
    expect(started).toBe(1);
    release({ heard: "one", replies: [], ok: true });
    expect((await first).status).toBe(200);
  });

  it("a request marked early is only ever checked for stop, never run", async () => {
    const r = await makeRig();
    expect((await r.call("/v1/utterance?early=1", { method: "POST", body: wav() })).status).toBe(409);
    expect(r.injected).toEqual([]);
    expect(r.stops).toEqual(["voice"]);
  });

  it("answers 200 ok:false when inject throws, without the profile path in the reply or the log", async () => {
    const r = await makeRig();
    r.state.inject = async () => {
      throw new Error("boom in C:\\Users\\casey\\secret");
    };
    const res = await r.call("/v1/utterance", { method: "POST", body: wav() });
    expect(res).toMatchObject({ status: 200, json: { ok: false } });
    expect(JSON.stringify(res.json)).not.toContain("casey");
    expect(r.logged.join()).not.toContain("casey");
  });

  it("scrubs the profile path out of replies", async () => {
    const r = await makeRig();
    r.state.inject = async () => ({ heard: "x", replies: ["No such file C:\\Users\\casey\\a.txt"], ok: false });
    const res = await r.call("/v1/utterance", { method: "POST", body: wav() });
    expect(res.json.replies).toEqual(["No such file <profile>\\a.txt"]);
  });
});

describe("bridge: the token file", () => {
  it("is written at start with the port and token, and deleted at stop", async () => {
    const r = await makeRig();
    const file = path.join(r.dir, BRIDGE_FILE);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ port: r.bridge.port, token: TOKEN });
    const port = r.bridge.port;
    await r.bridge.stop();
    expect(existsSync(file)).toBe(false);
    await expect(fetch(`http://127.0.0.1:${port}/v1/health`)).rejects.toThrow(); // nothing listens any more
  });

  it("holds a fresh random 32-byte hex token on each start and never logs it", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "jev-bridge-"));
    const logged: string[] = [];
    const tokens: string[] = [];
    for (let i = 0; i < 2; i++) {
      const bridge = new Bridge({
        log: { info: (e, d) => void logged.push(JSON.stringify([e, d])), warn: () => {}, error: () => {} },
        dir,
        port: 0,
        voiceOn: () => false,
        speechReady: () => true,
        inject: async () => ({ heard: "", replies: [], ok: true }),
        injectText: async () => ({ heard: "", replies: [], ok: true }),
        scrub: (t) => t,
        scrubReply: (t) => t,
        stopCheck: async () => null,
        stopTap: () => ({ heard: "", replies: [], ok: true }),
      });
      await bridge.start();
      tokens.push((JSON.parse(readFileSync(path.join(dir, BRIDGE_FILE), "utf8")) as { token: string }).token);
      await bridge.stop();
    }
    rmSync(dir, { recursive: true, force: true });
    for (const t of tokens) {
      expect(t).toMatch(/^[0-9a-f]{64}$/);
      expect(logged.join()).not.toContain(t);
    }
    expect(tokens[0]).not.toBe(tokens[1]);
  });

  it("leaves no file when the port is taken", async () => {
    const first = await makeRig();
    const dir = mkdtempSync(path.join(os.tmpdir(), "jev-bridge-"));
    const second = new Bridge({ log: quietLog, dir, port: first.bridge.port, voiceOn: () => false, speechReady: () => true, inject: async () => ({ heard: "", replies: [], ok: true }), injectText: async () => ({ heard: "", replies: [], ok: true }), scrub: (t) => t, scrubReply: (t) => t, stopCheck: async () => null, stopTap: () => ({ heard: "", replies: [], ok: true }) });
    await expect(second.start()).rejects.toThrow();
    expect(existsSync(path.join(dir, BRIDGE_FILE))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("parseWav", () => {
  it("reads PCM16 mono 16 kHz and rejects a data chunk longer than the file", () => {
    expect(parseWav(wav({ ms: 100 })).length).toBe(SAMPLE_RATE / 10);
    const cut = wav({ ms: 100 }).subarray(0, 100);
    expect(() => parseWav(cut)).toThrow();
  });
});

/** Polls until `cond` holds (the first request has reached inject). */
async function waitFor(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
}

describe("bridge: an answer that comes after the first reply", () => {
  /** A command that answers "Still working" at once and the rest when `finish` is called. */
  async function lateRig() {
    let finish: (result: InjectResult) => void = () => {};
    const later = new Promise<InjectResult>((resolve) => (finish = resolve));
    const timers: { ms: number; fire: () => void; off: boolean }[] = [];
    const r = await makeRig({
      after: (ms, fire) => {
        const t = { ms, fire, off: false };
        timers.push(t);
        return () => void (t.off = true);
      },
    });
    r.state.inject = async () => ({ heard: "find it", replies: ["Still working on that."], ok: true, later });
    const first = await r.call("/v1/utterance", { method: "POST", body: wav() });
    const fire = (ms: number) => timers.filter((t) => t.ms === ms && !t.off).forEach((t) => ((t.off = true), t.fire()));
    return { r, first, finish, fire, id: first.json.pending as string };
  }
  const done: InjectResult = { heard: "find it", replies: ["Found it."], ok: true };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("is fetched once by its random id, and the command counts as running until it is in", async () => {
    const { r, first, finish, fire, id } = await lateRig();
    expect(first.json).toEqual({ heard: "find it", replies: ["Still working on that."], ok: true, pending: id });
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect((await r.call("/v1/utterance", { method: "POST", body: wav() })).status).toBe(409);
    const held = r.call(`/v1/late/${id}`);
    await settle();
    fire(20_000); // the poll's own limit
    expect((await held).json).toEqual({ pending: id });
    finish(done);
    await settle();
    expect((await r.call(`/v1/late/${id}`)).json).toEqual({ ...done });
    expect((await r.call(`/v1/late/${id}`)).status).toBe(404);
  });

  it("answers a waiting poll the moment it is in", async () => {
    const { r, finish, id } = await lateRig();
    const held = r.call(`/v1/late/${id}`);
    await settle();
    finish(done);
    expect((await held).json).toEqual({ ...done });
  });

  it("gives nothing for any other id, and nothing without the token", async () => {
    const { r, finish, id } = await lateRig();
    finish(done);
    await settle();
    expect((await r.call(`/v1/late/${"0".repeat(32)}`)).status).toBe(404);
    expect((await r.call(`/v1/late/${id}`, { token: "wrong" })).status).toBe(401);
    expect((await r.call(`/v1/late/${id}`)).status).toBe(200);
  });

  it("is stopped and forgotten when the page stops asking", async () => {
    const { r, fire, id } = await lateRig();
    expect(r.stops).toEqual([]);
    fire(30_000);
    expect(r.stops).toEqual(["tap"]);
    expect((await r.call(`/v1/late/${id}`)).status).toBe(404);
  });
});

describe("bridge: due reminders", () => {
  it("go out with every health answer, scrubbed: the page remembers what it posted", async () => {
    let held = [{ text: "Reminder: open C:\\Users\\casey\\x", at: 5 }];
    const r = await makeRig({ notices: () => held });
    expect((await r.call("/v1/health")).json.notices).toEqual([{ text: "Reminder: open <profile>\\x", at: 5 }]);
    expect((await r.call("/v1/health")).json.notices).toHaveLength(1);
    held = [];
    expect((await r.call("/v1/health")).json).not.toHaveProperty("notices");
  });
});

describe("bridge: replies are never cut", () => {
  it("sends a list over 300 characters whole, with only the profile folder hidden", async () => {
    const list = `Numbers: ${Array.from({ length: 20 }, (_, i) => `${i + 1} C:\\Users\\casey\\report ${i}`).join(", ")}. Say a number`;
    const r = await makeRig({ scrub: (t) => t.slice(0, 300) });
    r.state.inject = async () => ({ heard: "show numbers", replies: [list], ok: true });
    const got = (await r.call("/v1/utterance", { method: "POST", body: wav() })).json.replies[0];
    expect(got).toBe(list.replaceAll("C:\\Users\\casey", "<profile>"));
    expect(got.length).toBeGreaterThan(300);
  });
});
