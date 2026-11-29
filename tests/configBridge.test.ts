import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig, loadConfig } from "../src/core/config";
import type { Logger } from "../src/core/log";

const recording = () => {
  const events: { event: string; data: unknown }[] = [];
  const log: Logger = { info: () => {}, warn: (event, data) => events.push({ event, data }), error: (event, data) => events.push({ event, data }) };
  return { log, events };
};
const load = (settings: Record<string, unknown>) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jl-cfg-bridge-"));
  writeFileSync(path.join(dir, "config.json"), JSON.stringify(settings));
  const { log, events } = recording();
  return { config: loadConfig(dir, log, "win32").config, events };
};

describe("PocketNotch bridge settings", () => {
  it("default to off and port 47615, and are not written into a fresh config file", () => {
    expect(defaultConfig("win32")).toMatchObject({ bridgeEnabled: false, bridgePort: 47_615 });
    const dir = mkdtempSync(path.join(os.tmpdir(), "jl-cfg-bridge-"));
    const r = loadConfig(dir, recording().log, "win32");
    const onDisk = JSON.parse(readFileSync(r.file, "utf8"));
    expect(onDisk).not.toHaveProperty("bridgeEnabled");
    expect(onDisk).not.toHaveProperty("bridgePort");
  });

  it("are read from config.json", () => {
    const { config, events } = load({ bridgeEnabled: true, bridgePort: 50_000 });
    expect(config).toMatchObject({ bridgeEnabled: true, bridgePort: 50_000 });
    expect(events).toEqual([]);
  });

  it("fall back (off, default port) and say so when mistyped, so a bad value never opens a port", () => {
    const { config, events } = load({ bridgeEnabled: "yes", bridgePort: 99_999 });
    expect(config).toMatchObject({ bridgeEnabled: false, bridgePort: 47_615 });
    expect(events.map((e) => (e.data as { key: string }).key).sort()).toEqual(["bridgeEnabled", "bridgePort"]);
    expect(load({ bridgeEnabled: 1, bridgePort: "47615" }).config).toMatchObject({ bridgeEnabled: false, bridgePort: 47_615 });
  });
});
