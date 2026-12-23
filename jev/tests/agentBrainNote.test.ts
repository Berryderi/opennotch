import { describe, expect, it } from "vitest";
import { readSlot } from "../src/control/agentRunner";
import { AgentDriver, type AgentDriverPorts } from "../src/control/agentVoice";
import { BRAIN_NOTES } from "../src/core/agent/brainSwitch";
import { CloudBrainError } from "../src/core/agent/claudeToolBrain";
import { resultPill } from "../src/core/agent/describe";
import type { BrainTurn } from "../src/core/agent/loop";
import { MAX_LONG_PILL_CHARS } from "../src/core/control/pageProtocol";
import { numberScreens } from "../src/core/control/screens";

const SCREENS = numberScreens([{ id: 1, primary: true, bounds: { x: 0, y: 0, w: 1920, h: 1080 }, work: { x: 0, y: 0, w: 1920, h: 1040 } }]);
const settle = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

describe("resultPill with the brain's note", () => {
  it("puts the note before the answer", () => {
    const pill = resultPill({ outcome: "answered", answer: "It is 9 pm.", steps: [] }, { note: BRAIN_NOTES.limit });
    expect(pill).toEqual({ text: "Today's cloud limit is used up; using the local model. It is 9 pm.", tone: "ok", long: true });
  });

  it("says why the cloud failed instead of blaming the local AI", () => {
    const pill = resultPill({ outcome: "brain_failed", steps: [] }, { note: BRAIN_NOTES.auth });
    expect(pill.text).toBe("Claude refused the API key: check it on the PC page");
    expect(pill.tone).toBe("warn");
    expect(resultPill({ outcome: "brain_failed", steps: [] }).text).toBe("The local AI didn't answer");
  });

  it("stays within the long pill's length", () => {
    const pill = resultPill({ outcome: "answered", answer: "word ".repeat(200), steps: [] }, { note: BRAIN_NOTES.no_key });
    expect(pill.text.length).toBeLessThanOrEqual(MAX_LONG_PILL_CHARS);
    expect(pill.text.startsWith(BRAIN_NOTES.no_key)).toBe(true);
  });

  it("is unchanged without a note", () => {
    expect(resultPill({ outcome: "answered", answer: "Hi.", steps: [] }, {})).toEqual(resultPill({ outcome: "answered", answer: "Hi.", steps: [] }));
  });
});

function driverWith(turns: (BrainTurn | Error)[], note: () => string | null) {
  const finished: { text: string }[] = [];
  const ports: AgentDriverPorts = {
    brain: {
      next: async () => {
        const t = turns.shift()!;
        if (t instanceof Error) throw t;
        return t;
      },
      takeNote: note,
    },
    slots: { read: readSlot(async () => ({ ok: true, text: "x" })) },
    readAsks: () => false,
    helper: { windows: async () => [], pointer: async () => ({ x: 1, y: 1 }) },
    screens: () => SCREENS,
    every: () => () => {},
    after: () => () => {},
    now: () => 0,
    log: { info() {}, warn() {}, error() {} },
    changed: () => {},
    finished: (pill) => void finished.push(pill),
  };
  return { driver: new AgentDriver(ports), finished };
}

describe("agent driver: the brain's note", () => {
  it("shows the note with the request's pill, taken once at the end", async () => {
    const notes = [BRAIN_NOTES.no_key];
    const r = driverWith([{ call: { name: "answer", args: { text: "Done thinking." } } }], () => notes.shift() ?? null);
    r.driver.start("what time is it");
    await settle();
    expect(r.finished.map((p) => p.text)).toEqual([`${BRAIN_NOTES.no_key}. Done thinking.`]);
    expect(notes).toEqual([]);
  });

  it("shows why the cloud failed", async () => {
    const r = driverWith([new CloudBrainError("connection")], () => BRAIN_NOTES.connection);
    r.driver.start("what time is it");
    await settle();
    expect(r.finished.map((p) => p.text)).toEqual([BRAIN_NOTES.connection]);
  });
});
