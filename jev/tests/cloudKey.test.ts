import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CloudKeyStore, keyLooksValid, type SecretCrypt } from "../src/core/cloudKey";
import type { Logger } from "../src/core/log";

// A made-up key of the right shape: never a real one, in this repo or anywhere.
const KEY = `sk-ant-api03-${"A".repeat(40)}_b-9`;

/** Stands in for Electron's safeStorage (DPAPI on Windows): reversible, and the stored bytes never hold the key as text. */
const crypt = (available = true): SecretCrypt => ({
  available: () => available,
  encrypt: (text) => Buffer.from([...Buffer.from(text, "utf8")].map((b) => b ^ 0x5a)),
  decrypt: (data) => Buffer.from([...data].map((b) => b ^ 0x5a)).toString("utf8"),
});
const recording = () => {
  const lines: string[] = [];
  const log: Logger = { info: (e, d) => lines.push(JSON.stringify([e, d])), warn: (e, d) => lines.push(JSON.stringify([e, d])), error: (e, d) => lines.push(JSON.stringify([e, d])) };
  return { log, lines };
};
const tmp = () => mkdtempSync(path.join(os.tmpdir(), "jl-key-"));

describe("keyLooksValid", () => {
  it("takes an Anthropic API key's shape only", () => {
    expect(keyLooksValid(KEY)).toBe(true);
    for (const bad of ["", "sk-ant-", "sk-ant-short", "hello world", `sk-ant-${"a".repeat(40)} `, `sk-ant-${"a".repeat(40)}\n`, `sk-ant-${"a".repeat(400)}`, `sk-proj-${"a".repeat(40)}`, 42, null]) {
      expect(keyLooksValid(bad), String(bad)).toBe(false);
    }
  });
});

describe("CloudKeyStore", () => {
  it("saves the key encrypted, reads it back, and the file never holds it as text", () => {
    const dir = tmp();
    const { log, lines } = recording();
    const store = new CloudKeyStore(path.join(dir, "claude-key.bin"), crypt(), log);
    expect(store.has()).toBe(false);
    expect(store.save(KEY)).toBe("saved");
    expect(store.has()).toBe(true);
    expect(new CloudKeyStore(path.join(dir, "claude-key.bin"), crypt(), log).read()).toBe(KEY);
    const raw = readFileSync(path.join(dir, "claude-key.bin"));
    expect(raw.toString("utf8")).not.toContain("sk-ant");
    expect(raw.toString("latin1")).not.toContain("sk-ant");
    expect(readdirSync(dir)).toEqual(["claude-key.bin"]);
    expect(lines.join("\n")).not.toContain("sk-ant");
  });

  it("trims what was pasted around the key", () => {
    const store = new CloudKeyStore(path.join(tmp(), "k.bin"), crypt(), recording().log);
    expect(store.save(`  ${KEY}\r\n`)).toBe("saved");
    expect(store.read()).toBe(KEY);
  });

  it("refuses text that is not a key, and keeps the one saved before", () => {
    const { log, lines } = recording();
    const store = new CloudKeyStore(path.join(tmp(), "k.bin"), crypt(), log);
    store.save(KEY);
    expect(store.save("my password is hunter2")).toBe("invalid");
    expect(store.read()).toBe(KEY);
    expect(lines.join("\n")).not.toContain("hunter2");
  });

  it("refuses to save when the PC can't encrypt it, rather than storing it plainly", () => {
    const file = path.join(tmp(), "k.bin");
    const store = new CloudKeyStore(file, crypt(false), recording().log);
    expect(store.save(KEY)).toBe("unavailable");
    expect(existsSync(file)).toBe(false);
    expect(store.has()).toBe(false);
  });

  it("removes the key", () => {
    const file = path.join(tmp(), "k.bin");
    const store = new CloudKeyStore(file, crypt(), recording().log);
    store.save(KEY);
    expect(store.remove()).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(store.has()).toBe(false);
    expect(store.read()).toBeNull();
    expect(store.remove()).toBe(true);
  });

  it("treats a file that won't decrypt or holds no key as no key, logging no content", () => {
    const file = path.join(tmp(), "k.bin");
    writeFileSync(file, Buffer.from("garbage"));
    const { log, lines } = recording();
    const broken: SecretCrypt = { ...crypt(), decrypt: () => { throw new Error(`cannot decrypt ${KEY}`); } };
    expect(new CloudKeyStore(file, broken, log).read()).toBeNull();
    expect(new CloudKeyStore(file, crypt(), log).read()).toBeNull();
    expect(lines.join("\n")).not.toContain("sk-ant");
    expect(lines.join("\n")).not.toContain("garbage");
  });

  it("does not decrypt again on every request", () => {
    let decrypts = 0;
    const counting: SecretCrypt = { ...crypt(), decrypt: (d) => (decrypts++, crypt().decrypt(d)) };
    const store = new CloudKeyStore(path.join(tmp(), "k.bin"), counting, recording().log);
    store.save(KEY);
    store.read();
    store.read();
    expect(decrypts).toBeLessThanOrEqual(1);
  });
});
