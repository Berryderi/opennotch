import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createLogger } from "../src/core/log";

it("writes one JSON object per line into a dated file", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jl-log-"));
  const log = createLogger(dir, () => new Date("2026-09-23T12:00:00Z"));
  log.info("resolved", { items: 3 });
  log.error("launch_failed", { entryId: "app:x" });
  const lines = readFileSync(path.join(dir, "2026-09-23.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(lines).toEqual([
    { ts: "2026-09-23T12:00:00.000Z", level: "info", event: "resolved", items: 3 },
    { ts: "2026-09-23T12:00:00.000Z", level: "error", event: "launch_failed", entryId: "app:x" },
  ]);
});
