import { expect, it } from "vitest";
import { ensureOllama, ollamaAppFile, type OllamaStartDeps } from "../src/core/voiceButton";

const APP = "C:\\Users\\u\\AppData\\Local\\Programs\\Ollama\\ollama app.exe";

/** Answers `reachable` from the list in order (the last answer repeats) and records what was spawned. */
function deps(answers: boolean[], over: Partial<OllamaStartDeps> = {}): OllamaStartDeps & { spawned: string[]; starting: number } {
  const spawned: string[] = [];
  let i = 0;
  const d = {
    spawned,
    starting: 0,
    reachable: async () => answers[Math.min(i++, answers.length - 1)] ?? false,
    appExists: (file: string) => file === APP,
    spawn: (file: string) => void spawned.push(file),
    sleep: async () => {},
    onStarting: () => void d.starting++,
    appFile: APP,
    port: 11434,
    ...over,
  };
  return d;
}

it("does nothing when Ollama already answers", async () => {
  const d = deps([true]);
  expect(await ensureOllama(d)).toBe("up");
  expect(d.spawned).toEqual([]);
  expect(d.starting).toBe(0);
});

it("starts the Ollama app when it does not answer, then waits for it", async () => {
  const d = deps([false, false, false, true]);
  expect(await ensureOllama(d)).toBe("started");
  expect(d.spawned).toEqual([APP]);
  expect(d.starting).toBe(1);
});

it("gives up after a bounded wait", async () => {
  const d = deps([false]);
  expect(await ensureOllama(d)).toBe("still_down");
  expect(d.spawned).toEqual([APP]);
});

it("never starts anything when the app is not installed at the fixed path", async () => {
  const d = deps([false], { appExists: () => false });
  expect(await ensureOllama(d)).toBe("no_app");
  expect(d.spawned).toEqual([]);
});

it("never starts anything without a LOCALAPPDATA folder", async () => {
  const d = deps([false], { appFile: null });
  expect(await ensureOllama(d)).toBe("no_app");
  expect(d.spawned).toEqual([]);
});

it("leaves a custom port alone: the app listens on 11434 only", async () => {
  const d = deps([false], { port: 11500 });
  expect(await ensureOllama(d)).toBe("not_default_port");
  expect(d.spawned).toEqual([]);
});

it("builds the app path from LOCALAPPDATA only", () => {
  expect(ollamaAppFile({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" })).toBe(APP);
  expect(ollamaAppFile({})).toBeNull();
  expect(ollamaAppFile({ LOCALAPPDATA: "" })).toBeNull();
});
