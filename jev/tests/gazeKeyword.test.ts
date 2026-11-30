import path from "node:path";
import type { KeywordSpotter } from "sherpa-onnx-node";
import { describe, expect, it, vi } from "vitest";
import { isClickCommand } from "../src/core/screen/commands";
import {
  CURSOR_KEYWORDS,
  isKeywordName,
  isKeywordSet,
  KEYWORD,
  KEYWORD_SPOKEN,
  KEYWORDS_LINE,
  KeywordListener,
  KeywordWorker,
  keywordsLine,
  spotterConfig,
  type KeywordName,
  type KeywordStream,
  type KwsReply,
  type KwsRequest,
  type KwsWorkerHandle,
  type Spotter,
} from "../src/core/gaze/keyword";
import { KWS_MODEL } from "../src/core/gaze/models";
import { nullLogger } from "../src/core/log";
import { SAMPLE_RATE } from "../src/core/voice";
import { modelReady } from "../src/core/voiceModel";
import { readWav } from "../src/core/wav";

describe("spotterConfig", () => {
  it("points at the pinned model's files and lists only 'open it', as the model's tokens", () => {
    const dir = path.join("C:", "models", "kws");
    const config = spotterConfig(dir);
    const names = KWS_MODEL.files.map((f) => path.join(dir, f.name));
    const { encoder, decoder, joiner } = config.modelConfig.transducer;
    expect([encoder, decoder, joiner, config.modelConfig.tokens].sort()).toEqual(names.sort());
    expect(encoder).toContain("encoder");
    expect(decoder).toContain("decoder");
    expect(joiner).toContain("joiner");
    expect(config.featConfig.sampleRate).toBe(SAMPLE_RATE);
    expect(KEYWORDS_LINE).toBe(`▁O P EN ▁IT @${KEYWORD}`);
    // sherpa-onnx splits the line on spaces: a space in the name is read as an unknown token and ends the process.
    expect(KEYWORD).not.toMatch(/\s/);
    expect(KEYWORD_SPOKEN).toBe("open it");
    expect(config.keywordsBuf).toBe(KEYWORDS_LINE);
    expect(config.keywordsBufSize).toBe(Buffer.byteLength(KEYWORDS_LINE, "utf8"));
  });
});

describe("keyword sets", () => {
  it("keeps icon mode's line exactly as v1", () => {
    expect(keywordsLine("icons")).toBe(KEYWORDS_LINE);
    expect(spotterConfig("m").keywordsBuf).toBe(KEYWORDS_LINE);
  });

  it("lists cursor mode's six phrases one per line, each reporting its own name", () => {
    const lines = keywordsLine("cursor").split("\n");
    expect(lines.map((l) => l.split("@")[1])).toEqual(Object.keys(CURSOR_KEYWORDS));
    // Tokens, then the keyword's own boost (:) and threshold (#), then its name (@): sherpa-onnx's keyword syntax.
    for (const line of lines) expect(line).toMatch(/^(▁?[A-Z]+ )+:\d+(\.\d+)? #\d+(\.\d+)? @[a-z_]+$/);
  });

  it("gives the spotter the cursor line and its byte length", () => {
    const config = spotterConfig("m", "cursor");
    expect(config.keywordsBuf).toBe(keywordsLine("cursor"));
    expect(config.keywordsBufSize).toBe(Buffer.byteLength(keywordsLine("cursor"), "utf8"));
  });

  it("maps each phrase to what it does; 'open it' double-clicks", () => {
    expect(CURSOR_KEYWORDS).toEqual({ click_it: "click", double_click: "double", open_it: "double", right_click: "right", scroll_down: "scrollDown", scroll_up: "scrollUp" });
    expect(isClickCommand("right")).toBe(true);
    expect(isClickCommand("scrollUp")).toBe(false);
  });

  it("knows its sets and names, and nothing else", () => {
    expect(isKeywordSet("cursor")).toBe(true);
    expect(isKeywordSet("eyes")).toBe(false);
    expect(isKeywordName(KEYWORD)).toBe(true);
    expect(isKeywordName("scroll_up")).toBe(true);
    expect(isKeywordName("toString")).toBe(false);
    expect(isKeywordName(null)).toBe(false);
  });
});

/** A spotter that is "ready" for `frames` decodes per batch and hears the keyword on the decodes listed in `hits`. */
class FakeSpotter implements Spotter<KeywordStream> {
  accepted: Float32Array[] = [];
  resets = 0;
  private decodes = 0;
  private pending = 0;
  private heard = "";
  constructor(
    private readonly hits: number[],
    private readonly frames = 2,
  ) {}
  createStream(): KeywordStream {
    return { acceptWaveform: ({ samples }) => void (this.accepted.push(samples), (this.pending += this.frames)) };
  }
  isReady(): boolean {
    return this.pending > 0;
  }
  decode(): void {
    this.pending--;
    this.decodes++;
    this.heard = this.hits.includes(this.decodes) ? KEYWORD : "";
  }
  getResult(): { keyword: string } {
    return { keyword: this.heard };
  }
  reset(): void {
    this.resets++;
    this.heard = "";
  }
}

describe("KeywordListener", () => {
  const batch = new Float32Array(SAMPLE_RATE / 10);

  it("returns null while nothing is heard, decoding everything that is ready", () => {
    const spotter = new FakeSpotter([]);
    const listener = new KeywordListener(spotter);
    expect(listener.accept(batch)).toBeNull();
    expect(listener.accept(batch)).toBeNull();
    expect(spotter.accepted).toHaveLength(2);
    expect(spotter.isReady()).toBe(false);
  });

  it("returns the keyword once and resets the stream so the same word is not reported again", () => {
    const spotter = new FakeSpotter([3]);
    const listener = new KeywordListener(spotter);
    expect(listener.accept(batch)).toBeNull();
    expect(listener.accept(batch)).toBe(KEYWORD);
    expect(spotter.resets).toBe(1);
    expect(listener.accept(batch)).toBeNull();
  });

  it("still decodes the rest of a batch after a hit", () => {
    const spotter = new FakeSpotter([1], 3);
    const listener = new KeywordListener(spotter);
    expect(listener.accept(batch)).toBe(KEYWORD);
    expect(spotter.isReady()).toBe(false);
  });
});

/** A worker that records what it was sent and replies or exits when told to. */
class FakeWorker implements KwsWorkerHandle {
  sent: KwsRequest[] = [];
  killed = false;
  private message: (m: KwsReply) => void = () => {};
  private exit: (code: number) => void = () => {};
  postMessage(m: KwsRequest): void {
    this.sent.push(m);
  }
  onMessage(cb: (m: KwsReply) => void): void {
    this.message = cb;
  }
  onExit(cb: (code: number) => void): void {
    this.exit = cb;
  }
  kill(): void {
    this.killed = true;
    this.exit(0);
  }
  reply(m: KwsReply): void {
    this.message(m);
  }
  crash(code: number): void {
    this.exit(code);
  }
}

function setup() {
  const workers: FakeWorker[] = [];
  const events = { onReady: vi.fn(), onKeyword: vi.fn(), onError: vi.fn(), onExit: vi.fn() };
  const worker = new KeywordWorker(
    () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    nullLogger,
    events,
    "C:\\Users\\casey",
  );
  return { workers, events, worker };
}

describe("KeywordWorker", () => {
  const samples = new Float32Array([0.1, -0.1]);

  it("spawns one worker on start and forwards each batch as { samples }", () => {
    const { workers, worker } = setup();
    worker.start();
    worker.start();
    expect(workers).toHaveLength(1);
    worker.feed(samples);
    expect(workers[0]!.sent).toEqual([{ samples }]);
  });

  it("drops batches while not started", () => {
    const { workers, worker } = setup();
    worker.feed(samples);
    expect(workers).toHaveLength(0);
  });

  it("surfaces ready, keyword and error replies", () => {
    const { workers, events, worker } = setup();
    worker.start();
    workers[0]!.reply({ type: "ready" });
    workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    workers[0]!.reply({ type: "error", error: "keyword model failed to load: boom" });
    expect(events.onReady).toHaveBeenCalledTimes(1);
    expect(events.onKeyword).toHaveBeenCalledWith(KEYWORD);
    expect(events.onError).toHaveBeenCalledWith("keyword model failed to load: boom");
  });

  it("logs the worker's error without the user's profile folder (sherpa-onnx names the model files, under AppData)", () => {
    const logged: Record<string, unknown>[] = [];
    const log = { ...nullLogger, error: (event: string, data?: Record<string, unknown>) => logged.push({ event, ...data }) };
    const workers: FakeWorker[] = [];
    const worker = new KeywordWorker(
      () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      log,
      { onReady: vi.fn(), onKeyword: vi.fn(), onError: vi.fn(), onExit: vi.fn() },
      "C:\\Users\\casey",
    );
    worker.start();
    workers[0]!.reply({ type: "error", error: "keyword model failed to load: cannot open c:\\users\\casey\\AppData\\Roaming\\x.onnx" });
    expect(logged).toEqual([{ event: "kws_failed", error: "keyword model failed to load: cannot open <profile>\\AppData\\Roaming\\x.onnx" }]);
  });

  it("reports an unexpected exit once, does not respawn, and drops later batches", () => {
    const { workers, events, worker } = setup();
    worker.start();
    workers[0]!.crash(1);
    workers[0]!.crash(1);
    expect(events.onExit).toHaveBeenCalledTimes(1);
    expect(events.onExit).toHaveBeenCalledWith(1);
    worker.feed(samples);
    expect(workers).toHaveLength(1);
    expect(workers[0]!.sent).toEqual([]);
  });

  it("ignores replies from a worker that has exited", () => {
    const { workers, events, worker } = setup();
    worker.start();
    workers[0]!.crash(1);
    workers[0]!.reply({ type: "keyword", keyword: KEYWORD });
    expect(events.onKeyword).not.toHaveBeenCalled();
  });

  it("kills the worker on stop without reporting that exit", () => {
    const { workers, events, worker } = setup();
    worker.start();
    worker.stop();
    expect(workers[0]!.killed).toBe(true);
    expect(events.onExit).not.toHaveBeenCalled();
    worker.feed(samples);
    expect(workers[0]!.sent).toEqual([]);
  });

  it("starts a fresh worker when started again after a stop", () => {
    const { workers, worker } = setup();
    worker.start();
    worker.stop();
    worker.start();
    expect(workers).toHaveLength(2);
    worker.feed(samples);
    expect(workers[1]!.sent).toEqual([{ samples }]);
  });
});

// Real model: runs only when JEV_KWS_MODEL_DIR holds the downloaded KWS_MODEL.
const modelDir = process.env.JEV_KWS_MODEL_DIR;
const haveModel = !!modelDir && modelReady(modelDir, KWS_MODEL);
const fixture = (name: string) => path.join(__dirname, "fixtures", name);
/** The page sends ~100 ms batches. */
const BATCH_SAMPLES = SAMPLE_RATE / 10;
/** The mic keeps streaming after a word; this much trailing silence lets the streaming model finish decoding it. */
const TRAILING_SILENCE_SAMPLES = SAMPLE_RATE;
const SILENCE_SECONDS = 10;

/** Onsets tried for 'open it': 0 to ~3 s, not all on the 100 ms batch grid, since speech is not. */
const ONSETS = 30;
const ONSET_STEP_S = 0.1;
const ONSET_JITTER_S = 0.03;
/** 80% of onsets. The spotter heard open-it.wav at 27 of these 30 (the Zira voice's too). */
const MIN_ONSET_HITS = 24;

let spotter: KeywordSpotter | undefined;
/** A fresh stream on one loaded spotter, as the worker keeps one stream for the session. */
async function realListener(): Promise<KeywordListener> {
  if (!spotter) spotter = new (await import("sherpa-onnx-node")).KeywordSpotter(spotterConfig(modelDir!));
  return new KeywordListener(spotter);
}

/** Feeds `samples` then trailing silence in page-sized batches; returns every keyword heard. */
function heard(listener: KeywordListener, samples: Float32Array): string[] {
  const all = new Float32Array(samples.length + TRAILING_SILENCE_SAMPLES);
  all.set(samples);
  const hits: string[] = [];
  for (let i = 0; i < all.length; i += BATCH_SAMPLES) {
    // A copy, as the page's batches arrive: acceptWaveform must not see a view into a larger buffer.
    const hit = listener.accept(all.slice(i, i + BATCH_SAMPLES));
    if (hit) hits.push(hit);
  }
  return hits;
}

describe.skipIf(!haveModel)("KeywordListener with the real model (set JEV_KWS_MODEL_DIR to run)", () => {
  it("hears 'open it' in open-it.wav", async () => {
    expect(heard(await realListener(), readWav(fixture("open-it.wav")))).toEqual([KEYWORD]);
  });

  it(`hears 'open it' wherever it starts: at least ${MIN_ONSET_HITS} of ${ONSETS} onsets`, async () => {
    const word = readWav(fixture("open-it.wav"));
    let hits = 0;
    for (let i = 0; i < ONSETS; i++) {
      const lead = Math.round(SAMPLE_RATE * (i * ONSET_STEP_S + ONSET_JITTER_S * (i % 3)));
      const samples = new Float32Array(lead + word.length);
      samples.set(word, lead);
      if (heard(await realListener(), samples).length > 0) hits++;
    }
    expect(hits).toBeGreaterThanOrEqual(MIN_ONSET_HITS);
  });

  it(`hears nothing in ${SILENCE_SECONDS} s of silence`, async () => {
    expect(heard(await realListener(), new Float32Array(SILENCE_SECONDS * SAMPLE_RATE))).toEqual([]);
  });

  // A lone "open" fired 9 times in an hour of the user's normal life (2026-09-28): it must no longer count.
  it.each(["open.wav", "hello-there.wav", "happen.wav", "open-the-door.wav", "hope-it.wav"])("hears nothing in %s", async (file) => {
    expect(heard(await realListener(), readWav(fixture(file)))).toEqual([]);
  });
});

let cursorSpotter: KeywordSpotter | undefined;
/** A fresh stream on one spotter loaded with cursor mode's six phrases. */
async function realCursorListener(): Promise<KeywordListener> {
  if (!cursorSpotter) cursorSpotter = new (await import("sherpa-onnx-node")).KeywordSpotter(spotterConfig(modelDir!, "cursor"));
  return new KeywordListener(cursorSpotter);
}

/** `word` at each of ONSETS start offsets, each on a fresh stream: the keywords heard each time. */
async function atEveryOnset(listen: () => Promise<KeywordListener>, word: Float32Array): Promise<string[][]> {
  const runs: string[][] = [];
  for (let i = 0; i < ONSETS; i++) {
    const lead = Math.round(SAMPLE_RATE * (i * ONSET_STEP_S + ONSET_JITTER_S * (i % 3)));
    const samples = new Float32Array(lead + word.length);
    samples.set(word, lead);
    runs.push(heard(await listen(), samples));
  }
  return runs;
}

/** 30 onsets of real decoding take ~5-10 s, over vitest's 5 s default (v1's own onset test times out under load too). */
const ONSET_TEST_TIMEOUT_MS = 60_000;

const CURSOR_PHRASES: [string, KeywordName][] = [
  ["click-it.wav", "click_it"],
  ["double-click.wav", "double_click"],
  ["open-it.wav", "open_it"],
  ["right-click.wav", "right_click"],
  ["scroll-down.wav", "scroll_down"],
  ["scroll-up.wav", "scroll_up"],
];
const CURSOR_NEGATIVES = [
  "open.wav", "hello-there.wav", "happen.wav", "open-the-door.wav", "hope-it.wav", "click.wav", "scroll.wav", "kick-it.wav",
  "trick-it.wav", "write-it.wav", "right-quick.wav", "roll-down.wav", "double.wav", "sick-of-it.wav", "quick-fit.wav",
];

describe.skipIf(!haveModel)("cursor mode's six phrases with the real model (set JEV_KWS_MODEL_DIR to run)", () => {
  it.each(CURSOR_PHRASES)("hears %s as %s", async (file, name) => {
    expect(heard(await realCursorListener(), readWav(fixture(file)))).toEqual([name]);
  });

  it.each(CURSOR_PHRASES)(`hears %s wherever it starts (at least ${MIN_ONSET_HITS} of ${ONSETS} onsets), never as another phrase`, async (file, name) => {
    const runs = await atEveryOnset(realCursorListener, readWav(fixture(file)));
    expect(runs.filter((r) => r.length > 0 && r.every((k) => k === name)).length).toBeGreaterThanOrEqual(MIN_ONSET_HITS);
    expect(runs.flat().filter((k) => k !== name)).toEqual([]);
  }, ONSET_TEST_TIMEOUT_MS);

  it.each(CURSOR_NEGATIVES)("hears nothing in %s", async (file) => {
    expect(heard(await realCursorListener(), readWav(fixture(file)))).toEqual([]);
  });

  it(`hears nothing in ${SILENCE_SECONDS} s of silence`, async () => {
    expect(heard(await realCursorListener(), new Float32Array(SILENCE_SECONDS * SAMPLE_RATE))).toEqual([]);
  });
});
