// The Claude API key for the cloud brain: entered by Andrei in the home window, stored encrypted with Electron's
// safeStorage (DPAPI on Windows, tied to his Windows account) in the app's data folder. Never in config.json, a log,
// a test fixture or the repo; the home window is only ever told whether a key is saved.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Logger } from "./log";

/** Electron's safeStorage, as this file needs it (main passes the real one; tests a stand-in). */
export interface SecretCrypt {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

/** An Anthropic API key's shape: "sk-ant-", then letters, digits, "-" and "_". Anything else was pasted by mistake. */
const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{20,250}$/;

export function keyLooksValid(key: unknown): key is string {
  return typeof key === "string" && KEY_SHAPE.test(key);
}

export type SaveResult = "saved" | "invalid" | "unavailable" | "failed";

export class CloudKeyStore {
  /** The decrypted key, once read; undefined: not read yet. */
  private cached: string | null | undefined;

  constructor(
    private readonly file: string,
    private readonly crypt: SecretCrypt,
    private readonly log: Logger,
  ) {}

  has(): boolean {
    return this.read() !== null;
  }

  read(): string | null {
    if (this.cached !== undefined) return this.cached;
    this.cached = null;
    if (!existsSync(this.file)) return null;
    try {
      const key = this.crypt.decrypt(readFileSync(this.file));
      if (keyLooksValid(key)) this.cached = key;
      else this.log.warn("cloud_key_unreadable", {});
    } catch {
      // The error's text could hold the key: only that it failed is logged.
      this.log.warn("cloud_key_unreadable", {});
    }
    return this.cached;
  }

  save(pasted: string): SaveResult {
    const key = pasted.trim();
    if (!keyLooksValid(key)) return "invalid";
    if (!this.crypt.available()) {
      this.log.warn("cloud_key_no_encryption", {});
      return "unavailable";
    }
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp`;
      writeFileSync(temp, this.crypt.encrypt(key));
      renameSync(temp, this.file);
      this.cached = key;
      this.log.info("cloud_key_saved", {});
      return "saved";
    } catch {
      this.log.error("cloud_key_save_failed", {});
      return "failed";
    }
  }

  remove(): boolean {
    try {
      rmSync(this.file, { force: true });
      this.cached = null;
      this.log.info("cloud_key_removed", {});
      return true;
    } catch {
      this.log.error("cloud_key_remove_failed", {});
      return false;
    }
  }
}
