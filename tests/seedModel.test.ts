import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { seedModel } from "../src/core/seedModel";
import { modelReady, type VoiceModel } from "../src/core/voiceModel";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const content: Record<string, string> = { "encoder.int8.onnx": "encoder bytes", "tokens.txt": "tok" };
const model: VoiceModel = {
  id: "seed-test",
  repo: "someone/seed-test",
  revision: "abc123",
  files: Object.entries(content).map(([name, body]) => ({ name, bytes: body.length, sha256: sha(body) })),
};

function sourceDir(bodies: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jl-seed-src-"));
  for (const [name, body] of Object.entries(bodies)) writeFileSync(path.join(dir, name), body);
  return dir;
}
const targetDir = () => path.join(mkdtempSync(path.join(os.tmpdir(), "jl-seed-dst-")), "model");

describe("seedModel", () => {
  it("copies a verified local copy into the model folder, with no network", async () => {
    const to = targetDir();
    await seedModel(sourceDir(content), to, model);
    expect(modelReady(to, model)).toBe(true);
    expect(readFileSync(path.join(to, "encoder.int8.onnx"), "utf8")).toBe("encoder bytes");
  });

  it("refuses a local file whose hash does not match, and leaves nothing of it behind", async () => {
    const to = targetDir();
    await expect(seedModel(sourceDir({ ...content, "tokens.txt": "bad" }), to, model)).rejects.toThrow(/tokens\.txt/);
    expect(existsSync(path.join(to, "tokens.txt"))).toBe(false);
    expect(readdirSync(to).filter((f) => f.endsWith(".part"))).toEqual([]);
  });

  it("says which file is missing from the local copy", async () => {
    const to = targetDir();
    mkdirSync(to, { recursive: true });
    await expect(seedModel(sourceDir({ "encoder.int8.onnx": "encoder bytes" }), to, model)).rejects.toThrow(/tokens\.txt/);
  });
});
