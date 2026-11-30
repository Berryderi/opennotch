import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig, loadConfig, setAgentBrain } from "../src/core/config";
import type { Logger } from "../src/core/log";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "jl-cfg-cloud-"));
const recording = () => {
  const events: { event: string; data: unknown }[] = [];
  const log: Logger = { info: () => {}, warn: (event, data) => events.push({ event, data }), error: (event, data) => events.push({ event, data }) };
  return { log, events };
};
const load = (settings: Record<string, unknown>) => {
  const dir = tmp();
  writeFileSync(path.join(dir, "config.json"), JSON.stringify(settings));
  const { log, events } = recording();
  return { config: loadConfig(dir, log, "win32").config, events };
};

describe("the agent's brain follows the Claude key saved on PocketNotch's PC page", () => {
  const withFile = (text: string) => {
    const dir = tmp();
    writeFileSync(path.join(dir, "config.json"), text);
    const { log, events } = recording();
    return { dir, log, events, config: loadConfig(dir, log, "win32").config };
  };

  it("saving a key chooses Claude, in memory and in config.json, keeping the rest of the file", () => {
    const { dir, log, events, config } = withFile(JSON.stringify({ hotkey: "Control+Alt+O", voiceAgentBrain: "local" }, null, 2) + "\n");
    setAgentBrain(config, "claude", dir, log);
    expect(config.voiceAgentBrain).toBe("claude");
    expect(JSON.parse(readFileSync(path.join(dir, "config.json"), "utf8"))).toEqual({ hotkey: "Control+Alt+O", voiceAgentBrain: "claude" });
    expect(events).toEqual([]);
  });

  it("removing the key goes back to the local model", () => {
    const { dir, log, config } = withFile(JSON.stringify({ voiceAgentBrain: "claude" }));
    setAgentBrain(config, "local", dir, log);
    expect(config.voiceAgentBrain).toBe("local");
    expect(JSON.parse(readFileSync(path.join(dir, "config.json"), "utf8")).voiceAgentBrain).toBe("local");
  });

  it("leaves config.json untouched when the brain is already the one asked for", () => {
    const text = '{ "voiceAgentBrain": "claude",   "hotkey": "Control+Alt+O" }';
    const { dir, log, config } = withFile(text);
    setAgentBrain(config, "claude", dir, log);
    expect(readFileSync(path.join(dir, "config.json"), "utf8")).toBe(text);
  });
});

describe("cloud brain settings", () => {
  it("default to the local model, Claude Haiku 5.5 if turned on, and one dollar a day", () => {
    for (const platform of ["win32", "linux"] as const) {
      const c = defaultConfig(platform);
      expect(c.voiceAgentBrain).toBe("local");
      expect(c.voiceAgentCloudModel).toBe("claude-haiku-5-5");
      expect(c.voiceAgentCloudDailyUsd).toBe(1);
    }
    const { config, events } = load({ hotkey: "Control+Alt+O" });
    expect(config.voiceAgentBrain).toBe("local");
    expect(events).toEqual([]);
  });

  it("are not written into a fresh config file", () => {
    const dir = tmp();
    const r = loadConfig(dir, recording().log, "win32");
    const onDisk = JSON.parse(readFileSync(r.file, "utf8"));
    for (const key of ["voiceAgentBrain", "voiceAgentCloudModel", "voiceAgentCloudDailyUsd"]) expect(onDisk).not.toHaveProperty(key);
  });

  it("take claude, a listed model and a spend limit as written", () => {
    const { config, events } = load({ voiceAgentBrain: "claude", voiceAgentCloudModel: "claude-sonnet-5-5", voiceAgentCloudDailyUsd: 2.5 });
    expect(config.voiceAgentBrain).toBe("claude");
    expect(config.voiceAgentCloudModel).toBe("claude-sonnet-5-5");
    expect(config.voiceAgentCloudDailyUsd).toBe(2.5);
    expect(events).toEqual([]);
    expect(load({ voiceAgentCloudDailyUsd: 0 }).config.voiceAgentCloudDailyUsd).toBe(0);
  });

  it("fall back to local for anything but claude or local, and say so", () => {
    for (const voiceAgentBrain of ["Claude", "cloud", true, 1, null, ["claude"]]) {
      const { config, events } = load({ voiceAgentBrain });
      expect(config.voiceAgentBrain).toBe("local");
      expect(events).toEqual([{ event: "config_value_invalid", data: { key: "voiceAgentBrain" } }]);
    }
  });

  it("refuse a model that is not in the list (an old one, a dated one, anything else) and use the default", () => {
    for (const voiceAgentCloudModel of ["claude-haiku-4-5", "claude-haiku-5-5-20260101", "gpt-5", "", 5, "toString"]) {
      const { config, events } = load({ voiceAgentCloudModel });
      expect(config.voiceAgentCloudModel).toBe("claude-haiku-5-5");
      expect(events).toEqual([{ event: "config_value_invalid", data: { key: "voiceAgentCloudModel" } }]);
    }
  });

  it("refuse a spend limit that is not a number of dollars at or above zero, and use one dollar", () => {
    for (const voiceAgentCloudDailyUsd of [-1, "1", null, Number.POSITIVE_INFINITY, [1], {}]) {
      const { config, events } = load({ voiceAgentCloudDailyUsd });
      expect(config.voiceAgentCloudDailyUsd).toBe(1);
      expect(events).toEqual([{ event: "config_value_invalid", data: { key: "voiceAgentCloudDailyUsd" } }]);
    }
  });
});
