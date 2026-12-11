import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDeviceRegistry,
  deviceName,
  DEVICE_IDLE_EXPIRY_MS,
  LAST_SEEN_SAVE_MS,
  COOKIE_REFRESH_MS,
  MAX_DEVICES,
  parseToken,
  SAVE_RETRY_MS,
  secretMatches,
} from "../src/lib/desk/devices.ts";

const DAY = 24 * 60 * 60 * 1000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "desk-devices-"));
const quiet = () => {
  const events = [];
  return { events, log: (event, fields) => events.push({ event, ...fields }) };
};
const clock = (start = 1_000_000) => {
  const c = { t: start, now: () => c.t };
  return c;
};

test("pair makes a 16-byte id and a 32-byte base64url secret; verify accepts it", () => {
  const r = createDeviceRegistry({ dir: null, log: quiet().log });
  const paired = r.pair("iPhone");
  const parts = parseToken(paired.token);
  assert.ok(parts);
  assert.equal(parts.id.length, 32);
  assert.equal(Buffer.from(parts.secret, "base64url").length, 32);
  assert.equal(paired.device.id, parts.id);
  assert.equal(paired.device.name, "iPhone");
  assert.equal("token" in paired.device, false);
  const v = r.verify(paired.token);
  assert.equal(v.ok, true);
  assert.deepEqual(v.device, { id: parts.id, name: "iPhone" });
  assert.equal(r.persistent, false);
});

test("tokens are random: two pairings never share an id or secret", () => {
  const r = createDeviceRegistry({ dir: null, log: quiet().log });
  const a = parseToken(r.pair("a").token);
  const b = parseToken(r.pair("b").token);
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.secret, b.secret);
});

test("only sha256(secret) is stored on disk, never the secret or the token; file is 0600", () => {
  const dir = tmp();
  const r = createDeviceRegistry({ dir, log: quiet().log });
  const { token } = r.pair("iPhone");
  const { secret } = parseToken(token);
  const text = fs.readFileSync(path.join(dir, "devices.json"), "utf8");
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes(token), false);
  const saved = JSON.parse(text);
  assert.equal(saved.version, 1);
  assert.equal(saved.devices[0].hash, crypto.createHash("sha256").update(secret).digest("hex"));
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, "devices.json")).mode & 0o777, 0o600);
  assert.equal(r.persistent, true);
});

test("malformed, unknown and wrong-secret tokens are refused with their reason", () => {
  const r = createDeviceRegistry({ dir: null, log: quiet().log });
  const { token } = r.pair("iPhone");
  const { id, secret } = parseToken(token);
  for (const bad of [null, undefined, "", 42, "abc", `${id}.${secret}x`, `${id.toUpperCase()}.${secret}`, `${id}.${secret.slice(0, -1)}+`, `${id}:${secret}`]) {
    assert.deepEqual(r.verify(bad), { ok: false, reason: "malformed" }, String(bad));
  }
  const other = crypto.randomBytes(16).toString("hex");
  assert.deepEqual(r.verify(`${other}.${secret}`), { ok: false, reason: "unknown" });
  const wrong = crypto.randomBytes(32).toString("base64url");
  assert.deepEqual(r.verify(`${id}.${wrong}`), { ok: false, reason: "wrong" });
});

test("secret check uses crypto.timingSafeEqual on two 32-byte hashes", () => {
  const secret = crypto.randomBytes(32).toString("base64url");
  const hash = crypto.createHash("sha256").update(secret).digest("hex");
  assert.equal(secretMatches(secret, hash), true);
  assert.equal(secretMatches(secret + "a", hash), false);
  assert.equal(secretMatches(secret, "00"), false, "a short stored hash is refused, never compared unequal-length");
  assert.equal(secretMatches(secret, "zz".repeat(32)), false);
  const src = fs.readFileSync(new URL("../src/lib/desk/devices.ts", import.meta.url), "utf8");
  assert.match(src, /timingSafeEqual\(got, want\)/);
  assert.match(src, /want\.length === 32 && got\.length === 32/);
});

test("90-day expiry: still valid just before, expired at the boundary (and not counted as unknown)", () => {
  const c = clock();
  const r = createDeviceRegistry({ dir: null, now: c.now, log: quiet().log });
  const { token, device } = r.pair("iPhone");
  c.t += DEVICE_IDLE_EXPIRY_MS - 1;
  assert.equal(r.verify(token).ok, true, "used just before the limit");
  c.t += DEVICE_IDLE_EXPIRY_MS - 1;
  assert.equal(r.verify(token).ok, true, "use slides the expiry");
  c.t += DEVICE_IDLE_EXPIRY_MS;
  assert.equal(r.isActive(device.id), false);
  assert.deepEqual(r.verify(token), { ok: false, reason: "expired" });
  assert.equal(r.list().length, 0);
});

test("removed ids are remembered for 90 days, then become unknown", () => {
  const c = clock();
  const r = createDeviceRegistry({ dir: null, now: c.now, log: quiet().log });
  const { token, device } = r.pair("iPhone");
  assert.deepEqual(r.remove(device.id), { saved: true });
  assert.equal(r.remove(device.id), false, "already gone");
  assert.deepEqual(r.verify(token), { ok: false, reason: "removed" });
  c.t += DEVICE_IDLE_EXPIRY_MS;
  assert.deepEqual(r.verify(token), { ok: false, reason: "unknown" });
});

test(`at most ${MAX_DEVICES} phones; removing one makes room`, () => {
  const r = createDeviceRegistry({ dir: null, log: quiet().log });
  const ids = [];
  for (let i = 0; i < MAX_DEVICES; i++) ids.push(r.pair(`p${i}`).device.id);
  assert.equal(r.pair("eleven"), "full");
  r.remove(ids[3]);
  assert.notEqual(r.pair("eleven"), "full");
  assert.equal(r.list().length, MAX_DEVICES);
});

test("remove all: every token refused at once, count returned", () => {
  const dir = tmp();
  const r = createDeviceRegistry({ dir, log: quiet().log });
  const tokens = [r.pair("a").token, r.pair("b").token, r.pair("c").token];
  assert.deepEqual(r.removeAll(), { count: 3, saved: true });
  for (const t of tokens) assert.deepEqual(r.verify(t), { ok: false, reason: "removed" });
  assert.equal(r.list().length, 0);
  const again = createDeviceRegistry({ dir, log: quiet().log });
  for (const t of tokens) assert.deepEqual(again.verify(t), { ok: false, reason: "removed" }, "removal survives a restart");
});

test("a pairing survives a restart (same folder)", () => {
  const dir = tmp();
  const { token, device } = createDeviceRegistry({ dir, log: quiet().log }).pair("iPhone");
  const r2 = createDeviceRegistry({ dir, log: quiet().log });
  assert.equal(r2.verify(token).ok, true);
  assert.deepEqual(r2.list().map((d) => d.id), [device.id]);
});

test("corrupt devices.json: starts empty, keeps the file as .bad, logs, never throws", () => {
  for (const junk of ["{not json", JSON.stringify({ version: 2, devices: [], removed: [] }), JSON.stringify({ version: 1, devices: [{ id: "x" }], removed: [] }), ""]) {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "devices.json"), junk);
    const q = quiet();
    const r = createDeviceRegistry({ dir, log: q.log });
    assert.equal(r.list().length, 0);
    assert.ok(q.events.some((e) => e.event === "desk.devices_file_unreadable"), junk);
    assert.equal(fs.readFileSync(path.join(dir, "devices.json.bad"), "utf8"), junk);
    assert.equal(fs.existsSync(path.join(dir, "devices.json")), false);
    r.pair("iPhone"); // and it can save again
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "devices.json"), "utf8")).devices.length, 1);
  }
});

test("missing devices.json is not an error (first run)", () => {
  const q = quiet();
  const r = createDeviceRegistry({ dir: path.join(tmp(), "not-yet"), log: q.log });
  assert.equal(r.list().length, 0);
  assert.equal(q.events.length, 0);
  r.pair("iPhone");
  assert.equal(r.list().length, 1, "the folder is made on the first save");
});

/** A fake fs over a Map that records every call. */
function fakeFs() {
  const files = new Map();
  const calls = [];
  return {
    files,
    calls,
    failRename: false,
    readFileSync(f) {
      calls.push(["read", f]);
      if (!files.has(f)) throw Object.assign(new Error("nope"), { code: "ENOENT" });
      return files.get(f);
    },
    writeFileSync(f, data, opts) {
      calls.push(["write", f, opts.mode]);
      files.set(f, data);
    },
    renameSync(from, to) {
      calls.push(["rename", from, to]);
      if (this.failRename) throw Object.assign(new Error("busy"), { code: "EPERM" });
      files.set(to, files.get(from));
      files.delete(from);
    },
    mkdirSync() {},
    unlinkSync(f) {
      calls.push(["unlink", f]);
      files.delete(f);
    },
  };
}

test("atomic save: writes a 0600 temp file, then renames it over devices.json (never writes it in place)", () => {
  const f = fakeFs();
  const r = createDeviceRegistry({ dir: "/data", fs: f, log: quiet().log });
  r.pair("iPhone");
  const target = path.join("/data", "devices.json");
  const writes = f.calls.filter((c) => c[0] === "write");
  assert.equal(writes.length, 1);
  assert.notEqual(writes[0][1], target);
  assert.match(writes[0][1], /\.tmp$/);
  assert.equal(writes[0][2], 0o600);
  assert.deepEqual(f.calls.find((c) => c[0] === "rename"), ["rename", writes[0][1], target]);
  assert.deepEqual([...f.files.keys()], [target], "no temp file left behind");
});

test("a failed rename leaves the old devices.json whole, removes the temp file and logs", () => {
  const f = fakeFs();
  const r = createDeviceRegistry({ dir: "/data", fs: f, log: quiet().log });
  const first = r.pair("first").token;
  const target = path.join("/data", "devices.json");
  const before = f.files.get(target);
  f.failRename = true;
  const q = quiet();
  const r2 = createDeviceRegistry({ dir: "/data", fs: f, log: q.log });
  r2.pair("second");
  assert.equal(f.files.get(target), before, "old file untouched");
  assert.deepEqual([...f.files.keys()], [target], "temp file cleaned up");
  assert.ok(q.events.some((e) => e.event === "desk.devices_file_write_failed"));
  assert.equal(r2.verify(first).ok, true, "memory is still right");
});

test("lastSeenAt is written at most once an hour; the cookie refresh at most once a day", () => {
  const c = clock();
  const f = fakeFs();
  const r = createDeviceRegistry({ dir: "/data", fs: f, now: c.now, log: quiet().log });
  const { token } = r.pair("iPhone");
  const writes = () => f.calls.filter((x) => x[0] === "write").length;
  const w0 = writes();
  assert.equal(r.verify(token).refreshCookie, false, "just paired: the cookie is fresh");
  for (let i = 0; i < 50; i++) {
    c.t += 1000;
    r.verify(token);
  }
  assert.equal(writes(), w0, "no write for frequent use");
  c.t += LAST_SEEN_SAVE_MS;
  r.verify(token);
  assert.equal(writes(), w0 + 1, "one write after an hour");
  c.t += COOKIE_REFRESH_MS;
  assert.equal(r.verify(token).refreshCookie, true);
  r.cookieSent(parseToken(token).id);
  assert.equal(r.verify(token).refreshCookie, false, "only once a day");
});

test("online tracking: polling counts as active", () => {
  const r = createDeviceRegistry({ dir: null, log: quiet().log });
  const { device } = r.pair("iPhone");
  r.pollStart(device.id);
  r.pollStart(device.id);
  assert.equal(r.isPolling(device.id), true);
  r.pollEnd(device.id);
  assert.equal(r.isPolling(device.id), true);
  r.pollEnd(device.id);
  assert.equal(r.isPolling(device.id), false);
  assert.ok(r.lastActive(device.id) > 0);
});

test("device names come from the browser, or a cleaned given name", () => {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
  const android = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36";
  assert.equal(deviceName(undefined, iphone), "iPhone");
  assert.equal(deviceName(undefined, android), "Android phone");
  assert.equal(deviceName(undefined, null), "Phone");
  assert.equal(deviceName("  My\u0000 phone\n ", iphone), "My phone");
  assert.equal(deviceName("x".repeat(100), null).length, 40);
  assert.equal(deviceName("   ", iphone), "iPhone");
  assert.equal(deviceName(12, android), "Android phone");
});

test("nothing logged ever contains a secret", () => {
  const q = quiet();
  const dir = tmp();
  const r = createDeviceRegistry({ dir, log: q.log });
  const { token, device } = r.pair("iPhone");
  r.verify(token);
  r.remove(device.id);
  r.removeAll();
  const { secret } = parseToken(token);
  assert.equal(JSON.stringify(q.events).includes(secret), false);
});

test("load ignores nothing silently: a valid file round-trips exactly", () => {
  const dir = tmp();
  const c = clock(5 * DAY);
  const r = createDeviceRegistry({ dir, now: c.now, log: quiet().log });
  r.pair("a");
  const { device } = r.pair("b");
  r.remove(device.id);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "devices.json"), "utf8"));
  assert.equal(saved.devices.length, 1);
  assert.deepEqual(saved.removed.map((x) => [x.id, x.reason]), [[device.id, "removed"]]);
});

// ---- Review round 1 (PR #40)
test("review 1: a removal that can't be saved says so, stays removed in memory, and is saved once the disk works", () => {
  const f = fakeFs();
  const c = clock();
  const r = createDeviceRegistry({ dir: "/data", fs: f, now: c.now, log: quiet().log });
  const a = r.pair("a");
  const b = r.pair("b");
  f.failRename = true;
  const res = r.remove(a.device.id);
  assert.deepEqual(res, { saved: false }, "remove reports the failed save");
  assert.deepEqual(r.verify(a.token), { ok: false, reason: "removed" }, "still refused at once (in memory)");
  assert.equal(r.unsaved(), true, "the registry knows it has unsaved changes");
  assert.deepEqual(r.removeAll(), { count: 1, saved: false });
  f.failRename = false;
  c.t += SAVE_RETRY_MS;
  r.list(); // a later use retries the save
  assert.equal(r.unsaved(), false);
  const restarted = createDeviceRegistry({ dir: "/data", fs: f, now: c.now, log: quiet().log });
  assert.deepEqual(restarted.verify(a.token), { ok: false, reason: "removed" }, "never resurrected after a restart");
  assert.deepEqual(restarted.verify(b.token), { ok: false, reason: "removed" });
});

test("review 1: a pairing that can't be saved is not handed out (fail closed)", () => {
  const f = fakeFs();
  const r = createDeviceRegistry({ dir: "/data", fs: f, log: quiet().log });
  f.failRename = true;
  assert.equal(r.pair("a"), "unsaved");
  assert.equal(r.list().length, 0, "nothing paired in memory either");
});

test("review 4: the cookie refresh stays due until the cookie is actually sent", () => {
  const c = clock();
  const r = createDeviceRegistry({ dir: null, now: c.now, log: quiet().log });
  const { token, device } = r.pair("iPhone");
  c.t += COOKIE_REFRESH_MS;
  assert.equal(r.verify(token).refreshCookie, true, "due (a route that doesn't send cookies saw it)");
  assert.equal(r.verify(token).refreshCookie, true, "still due: nothing was sent yet");
  r.cookieSent(device.id);
  assert.equal(r.verify(token).refreshCookie, false, "sent: not due for another day");
});

// ---- Stay paired v2: internal-note and the #40 review
test("only the Tailscale account that paired a phone can use it", () => {
  const c = clock();
  const q = quiet();
  const r = createDeviceRegistry({ dir: null, now: c.now, log: q.log });
  const { token, device } = r.pair("iPhone", "andrei@example.com");
  assert.equal(r.verify(token, "andrei@example.com").ok, true);
  c.t += 60_000;
  for (const other of ["someone@else.com", "ANDREI@example.com", null, undefined, ""]) {
    assert.deepEqual(r.verify(token, other), { ok: false, reason: "account" }, String(other));
  }
  assert.equal(r.list()[0].lastSeenAt, c.t - 60_000, "a refused account does not count as the phone being seen");
  assert.ok(q.events.some((e) => e.event === "desk.device_login_mismatch" && e.id === device.id));
  assert.equal(JSON.stringify(q.events).includes("@"), false, "no account name is logged");
  assert.equal("login" in r.list()[0], false, "the account is not part of the phone list");
});

test("a phone paired with no account (a tagged device) works only with no account", () => {
  const r = createDeviceRegistry({ dir: null, log: quiet().log });
  const { token } = r.pair("tagged", null);
  assert.equal(r.verify(token, null).ok, true);
  assert.equal(r.verify(token).ok, true);
  assert.deepEqual(r.verify(token, "someone@else.com"), { ok: false, reason: "account" });
});

test("the paired account survives a restart; a record without one counts as no account", () => {
  const dir = tmp();
  const { token } = createDeviceRegistry({ dir, log: quiet().log }).pair("iPhone", "andrei@example.com");
  const again = createDeviceRegistry({ dir, log: quiet().log });
  assert.deepEqual(again.verify(token, "someone@else.com"), { ok: false, reason: "account" });
  assert.equal(again.verify(token, "andrei@example.com").ok, true);

  const file = path.join(dir, "devices.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  delete saved.devices[0].login; // written by #40, before accounts were kept
  fs.writeFileSync(file, JSON.stringify(saved));
  const old = createDeviceRegistry({ dir, log: quiet().log });
  assert.equal(old.verify(token, null).ok, true);
  assert.equal(old.verify(token, "andrei@example.com").ok, false);
});

test("a devices.json whose account is not text is treated as corrupt", () => {
  const dir = tmp();
  createDeviceRegistry({ dir, log: quiet().log }).pair("iPhone", "andrei@example.com");
  const file = path.join(dir, "devices.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  saved.devices[0].login = 7;
  fs.writeFileSync(file, JSON.stringify(saved));
  assert.equal(createDeviceRegistry({ dir, log: quiet().log }).list().length, 0);
  assert.equal(fs.existsSync(`${file}.bad`), true);
});

test("finding 6: while the disk fails, requests retry the save at most once every 5 s", () => {
  const c = clock();
  const f = fakeFs();
  const r = createDeviceRegistry({ dir: "/data", fs: f, now: c.now, log: quiet().log });
  const { token } = r.pair("a");
  const b = r.pair("b");
  const writes = () => f.calls.filter((x) => x[0] === "write").length;
  const forged = `${crypto.randomBytes(16).toString("hex")}.${crypto.randomBytes(32).toString("base64url")}`;
  f.failRename = true;
  c.t += LAST_SEEN_SAVE_MS; // the hourly last-seen write is now due, and it fails
  let from = writes();
  for (let i = 0; i < 20; i++) {
    r.verify(token);
    r.verify(forged);
    r.list();
    c.t += 100;
  }
  assert.equal(writes() - from, 1, "60 requests in 2 s: one attempt");
  c.t += SAVE_RETRY_MS;
  from = writes();
  for (let i = 0; i < 20; i++) r.verify(token);
  assert.equal(writes() - from, 1, "5 s later: one more");
  from = writes();
  assert.deepEqual(r.remove(b.device.id), { saved: false });
  assert.equal(writes() - from, 1, "a removal asked for by the person is always attempted at once");
  assert.equal(r.unsaved(), true);
});
