// Paired phones ("stay paired", docs/notes/10-stay-paired-design.md). A phone trades the 6-digit code once for a
// device token `<id>.<secret>` that the server sets as an HttpOnly cookie. Only sha256(secret) is kept here, and on
// disk in `devices.json` when DESK_DATA_DIR is set (the desktop app sets it); without it, phones live in memory only.
// Pure: the clock, the file system and the logger are injected, so tests can drive expiry and break the disk.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as nodeFs from "node:fs";
import * as path from "node:path";

export const DEVICE_COOKIE = "__Host-opennotch-device";
/** A phone unused this long is treated as removed ("expired"). Also how long removed ids are remembered. */
export const DEVICE_IDLE_EXPIRY_MS = 90 * 24 * 60 * 60 * 1000;
export const MAX_DEVICES = 10;
/** lastSeenAt is written to disk at most this often per phone (not on every long-poll). */
export const LAST_SEEN_SAVE_MS = 60 * 60 * 1000;
/** The cookie is re-sent at most this often while the phone is in use, so the browser's expiry slides too. */
export const COOKIE_REFRESH_MS = 24 * 60 * 60 * 1000;
/** After a failed write, requests wait this long before trying again (a failing disk must not mean a write each request). */
export const SAVE_RETRY_MS = 5_000;
export const DEVICES_FILE = "devices.json";
const MAX_NAME_LEN = 40;

const ID_RE = /^[0-9a-f]{32}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
// id: 16 bytes hex; secret: 32 bytes base64url without padding (43 chars).
const TOKEN_RE = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/;
const TOKEN_LEN = 32 + 1 + 43;

/** login: the Tailscale account the phone paired from (`tailscale-user-login`), or null when there was none. */
export type DeviceRecord = { id: string; name: string; login?: string | null; hash: string; pairedAt: number; lastSeenAt: number | null };
export type RemovedRecord = { id: string; at: number; reason: "removed" | "expired" };
export type DeviceView = { id: string; name: string; pairedAt: number; lastSeenAt: number | null };
/** Why a token was refused. removed/expired are told to the phone; the rest read as "not paired". None counts toward the
 *  lockout. "account": a right token from another Tailscale account (the phone keeps its cookie). */
export type RefuseReason = "malformed" | "unknown" | "wrong" | "account" | "removed" | "expired";
export type Verify = { ok: true; device: { id: string; name: string }; refreshCookie: boolean } | { ok: false; reason: RefuseReason };

/** The parts of node:fs the registry uses (tests pass a fake one). */
export type FsLike = {
  readFileSync(file: string, encoding: "utf8"): string;
  writeFileSync(file: string, data: string, options: { mode: number }): void;
  renameSync(from: string, to: string): void;
  mkdirSync(dir: string, options: { recursive: true }): unknown;
  unlinkSync(file: string): void;
};
export type Log = (event: string, fields?: Record<string, unknown>) => void;

const defaultLog: Log = (event, fields = {}) => console.warn(JSON.stringify({ event, ...fields }));
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** A fresh token: 16 random bytes of id (not secret, it names the phone) and 32 random bytes of secret. */
export function makeToken(): { id: string; secret: string; token: string } {
  const id = randomBytes(16).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  return { id, secret, token: `${id}.${secret}` };
}

/** `<id>.<secret>` split, or null for anything else (checked before any lookup). */
export function parseToken(token: unknown): { id: string; secret: string } | null {
  if (typeof token !== "string" || token.length !== TOKEN_LEN) return null;
  const m = TOKEN_RE.exec(token);
  return m ? { id: m[1], secret: m[2] } : null;
}

/** sha256(secret) of a token compared with a stored hash in constant time (both are 32 bytes). */
export function secretMatches(secret: string, hashHex: string): boolean {
  const want = Buffer.from(hashHex, "hex");
  const got = Buffer.from(sha256(secret), "hex");
  return want.length === 32 && got.length === 32 && timingSafeEqual(got, want);
}

/** A short name for the phone, from the name it sent or its browser's User-Agent. */
export function deviceName(given: unknown, userAgent: string | null): string {
  if (typeof given === "string") {
    const clean = given.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LEN);
    if (clean) return clean;
  }
  const ua = userAgent ?? "";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Linux/.test(ua)) return "Linux";
  return "Phone";
}

type FileShape = { version: 1; devices: DeviceRecord[]; removed: RemovedRecord[] };

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
function validFile(v: unknown): v is FileShape {
  if (!v || typeof v !== "object") return false;
  const f = v as Partial<FileShape>;
  if (f.version !== 1 || !Array.isArray(f.devices) || !Array.isArray(f.removed)) return false;
  const deviceOk = (d: DeviceRecord) =>
    !!d && typeof d === "object" && ID_RE.test(d.id) && typeof d.name === "string" && (d.login == null || typeof d.login === "string") && HASH_RE.test(d.hash) && isNum(d.pairedAt) && (d.lastSeenAt === null || isNum(d.lastSeenAt));
  const removedOk = (r: RemovedRecord) => !!r && typeof r === "object" && ID_RE.test(r.id) && isNum(r.at) && (r.reason === "removed" || r.reason === "expired");
  return f.devices.every(deviceOk) && f.removed.every(removedOk);
}

export type DeviceRegistry = ReturnType<typeof createDeviceRegistry>;

/**
 * `dir`: the folder for devices.json, or null for memory only. Loaded on creation; an unreadable or corrupt file is
 * renamed to devices.json.bad and the registry starts empty (it never throws).
 */
export function createDeviceRegistry(opts: { dir: string | null; now?: () => number; fs?: FsLike; log?: Log }) {
  const now = opts.now ?? Date.now;
  const fs: FsLike = opts.fs ?? nodeFs;
  const log = opts.log ?? defaultLog;
  const file = opts.dir ? path.join(opts.dir, DEVICES_FILE) : null;
  let devices: DeviceRecord[] = [];
  let removed: RemovedRecord[] = [];
  const savedSeen = new Map<string, number>(); // lastSeenAt as last written to disk
  const cookieSent = new Map<string, number>(); // when this process last sent the cookie (memory only)
  const activeAt = new Map<string, number>(); // last request (memory only, for the online dot)
  const polling = new Map<string, number>(); // open long-polls per phone
  let dirty = false; // a save failed: memory is ahead of the disk (retried by later requests, SAVE_RETRY_MS apart)
  let failedAt = -Infinity; // when the last save failed

  if (file) {
    let text: string | null = null;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") bad(error);
    }
    if (text !== null) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* handled below */
      }
      if (validFile(parsed)) {
        devices = parsed.devices;
        removed = parsed.removed;
        for (const d of devices) savedSeen.set(d.id, d.lastSeenAt ?? d.pairedAt);
      } else bad(null);
    }
  }

  /** Corrupt or unreadable devices.json: keep it aside as .bad and start with no phones. */
  function bad(error: unknown) {
    log("desk.devices_file_unreadable", { error: error instanceof Error ? (error as NodeJS.ErrnoException).code ?? error.message : "invalid contents" });
    if (!file) return;
    try {
      fs.renameSync(file, `${file}.bad`);
    } catch {
      /* nothing more to do: the next save replaces it */
    }
  }

  /**
   * Atomic write: a temp file (mode 0600) renamed over devices.json. false when it failed: it is logged, memory stays
   * right (a removed phone stays refused), and later uses of the registry try again until it works.
   */
  function save(): boolean {
    if (!file) return true;
    const data: FileShape = { version: 1, devices, removed };
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
      for (const d of devices) savedSeen.set(d.id, d.lastSeenAt ?? d.pairedAt);
      dirty = false;
      return true;
    } catch (error) {
      dirty = true;
      failedAt = now();
      log("desk.devices_file_write_failed", { error: (error as NodeJS.ErrnoException)?.code ?? String(error) });
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* the temp file was never made */
      }
      return false;
    }
  }
  /** Within SAVE_RETRY_MS of a failed write: writes that only a passing request wants are left for later. */
  const backingOff = () => now() - failedAt < SAVE_RETRY_MS;
  /** `changed` (something to write now), else a pending save from an earlier failure once the pause is over. */
  const saveIf = (changed: boolean) => (changed || (dirty && !backingOff()) ? save() : !dirty);

  const lastUse = (d: DeviceRecord) => d.lastSeenAt ?? d.pairedAt;

  /** Phones unused for DEVICE_IDLE_EXPIRY_MS move to `removed` (reason expired); old removed ids are forgotten. */
  function sweep(t: number): boolean {
    const expired = devices.filter((d) => t - lastUse(d) >= DEVICE_IDLE_EXPIRY_MS);
    const keptRemoved = removed.filter((r) => t - r.at < DEVICE_IDLE_EXPIRY_MS);
    const changed = expired.length > 0 || keptRemoved.length !== removed.length;
    if (expired.length) {
      devices = devices.filter((d) => !expired.includes(d));
      for (const d of expired) forgetMemory(d.id);
      keptRemoved.push(...expired.map((d) => ({ id: d.id, at: t, reason: "expired" as const })));
      for (const d of expired) log("desk.device_expired", { id: d.id });
    }
    removed = keptRemoved;
    return changed;
  }

  function forgetMemory(id: string) {
    savedSeen.delete(id);
    cookieSent.delete(id);
    activeAt.delete(id);
  }

  function removeOne(id: string, t: number) {
    devices = devices.filter((d) => d.id !== id);
    removed = [...removed.filter((r) => r.id !== id), { id, at: t, reason: "removed" }];
    forgetMemory(id);
  }

  return {
    persistent: file !== null,

    /** A new phone: the token (for the one Set-Cookie) and its public view, or "full" at MAX_DEVICES. */
    /** "unsaved": devices.json couldn't be written, so no token is handed out (fail closed). */
    pair(name: string, login: string | null = null): { token: string; device: DeviceView } | "full" | "unsaved" {
      const t = now();
      saveIf(sweep(t));
      if (devices.length >= MAX_DEVICES) return "full";
      const { id, secret, token } = makeToken();
      const record: DeviceRecord = { id, name, login, hash: sha256(secret), pairedAt: t, lastSeenAt: t };
      devices = [...devices, record];
      if (!save()) {
        devices = devices.filter((d) => d !== record);
        return "unsaved";
      }
      cookieSent.set(id, t);
      activeAt.set(id, t);
      log("desk.device_paired", { id });
      return { token, device: { id, name, pairedAt: t, lastSeenAt: t } };
    },

    /**
     * Checks a token from a cookie, sent by the Tailscale account `login` (null: none). Only the account that paired
     * the phone may use it, and "none" is an account of its own: a phone paired without one (a tagged device) is
     * refused as soon as one shows up. On success it also marks the phone as seen (written at most once an hour).
     */
    verify(token: unknown, login: string | null = null): Verify {
      const parts = parseToken(token);
      if (!parts) return { ok: false, reason: "malformed" };
      const t = now();
      saveIf(sweep(t));
      const device = devices.find((d) => d.id === parts.id);
      if (!device) {
        const gone = removed.find((r) => r.id === parts.id);
        return { ok: false, reason: gone ? gone.reason : "unknown" };
      }
      if (!secretMatches(parts.secret, device.hash)) return { ok: false, reason: "wrong" };
      if ((device.login ?? null) !== login) {
        log("desk.device_login_mismatch", { id: device.id });
        return { ok: false, reason: "account" };
      }
      device.lastSeenAt = t;
      activeAt.set(device.id, t);
      if (t - (savedSeen.get(device.id) ?? 0) >= LAST_SEEN_SAVE_MS && !backingOff()) save();
      // Only "due": the stamp moves when the cookie is really sent (cookieSent), not on routes that don't send it.
      const refreshCookie = t - (cookieSent.get(device.id) ?? 0) >= COOKIE_REFRESH_MS;
      return { ok: true, device: { id: device.id, name: device.name }, refreshCookie };
    },

    /** The refreshed cookie went out to this phone (GET /api/desk/status). */
    cookieSent(id: string) {
      cookieSent.set(id, now());
    },

    /** true while a change (a removal) is only in memory because devices.json couldn't be written. */
    unsaved: () => dirty,

    /** Still paired (not removed or expired)? Long-polls ask this when they are woken. */
    isActive(id: string): boolean {
      const device = devices.find((d) => d.id === id);
      return !!device && now() - lastUse(device) < DEVICE_IDLE_EXPIRY_MS;
    },

    /** Remove one phone at once (refused from now on, even if saving fails). false: no such paired phone.
     *  saved false: devices.json couldn't be written, so a restart now could bring the phone back: tell the user. */
    remove(id: string): false | { saved: boolean } {
      if (!devices.some((d) => d.id === id)) return false;
      removeOne(id, now());
      log("desk.device_removed", { id });
      return { saved: save() };
    },

    /** Remove every phone: how many there were, and whether that was saved. */
    removeAll(): { count: number; saved: boolean } {
      const t = now();
      const ids = devices.map((d) => d.id);
      for (const id of ids) removeOne(id, t);
      log("desk.devices_removed_all", { count: ids.length });
      return { count: ids.length, saved: saveIf(ids.length > 0) };
    },

    /** The paired phones, oldest first (no hashes). */
    list(): DeviceView[] {
      saveIf(sweep(now()));
      return devices.map((d) => ({ id: d.id, name: d.name, pairedAt: d.pairedAt, lastSeenAt: d.lastSeenAt }));
    },

    /** Memory-only activity for the PC list's online dot. */
    lastActive: (id: string) => activeAt.get(id) ?? 0,
    pollStart(id: string) {
      polling.set(id, (polling.get(id) ?? 0) + 1);
    },
    pollEnd(id: string) {
      const n = (polling.get(id) ?? 1) - 1;
      if (n > 0) polling.set(id, n);
      else polling.delete(id);
      activeAt.set(id, now());
    },
    isPolling: (id: string) => (polling.get(id) ?? 0) > 0,
  };
}

const g = globalThis as typeof globalThis & { __deskDevices?: DeviceRegistry };
/** The server's one registry (shared by every /api/desk/* handler), loaded on first use from DESK_DATA_DIR. */
export function deviceRegistry(): DeviceRegistry {
  return (g.__deskDevices ??= createDeviceRegistry({ dir: process.env.DESK_DATA_DIR?.trim() || null }));
}
