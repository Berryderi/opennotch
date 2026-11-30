import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { moveOldUserData } = require("../desktop/migrate.cjs");

const fresh = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "on-migrate-"));
  return { from: path.join(dir, "pocketnotch"), to: path.join(dir, "opennotch") };
};
const seed = (dir) => {
  mkdirSync(path.join(dir, "jev"), { recursive: true });
  writeFileSync(path.join(dir, "settings.json"), '{"startWithWindows":true}');
  writeFileSync(path.join(dir, "jev", "claude-key.bin"), "v10-encrypted");
};

test("userData move: the old folder moves to the new name with everything in it", () => {
  const { from, to } = fresh();
  seed(from);
  assert.deepEqual(moveOldUserData(from, to), { result: "moved", use: to });
  assert.equal(existsSync(from), false);
  assert.equal(readFileSync(path.join(to, "settings.json"), "utf8"), '{"startWithWindows":true}');
  assert.equal(readFileSync(path.join(to, "jev", "claude-key.bin"), "utf8"), "v10-encrypted");
});

test("userData move: nothing to do once moved, or on a new PC", () => {
  const moved = fresh();
  seed(moved.to);
  assert.deepEqual(moveOldUserData(moved.from, moved.to), { result: "already_moved", use: moved.to });
  const blank = fresh();
  assert.deepEqual(moveOldUserData(blank.from, blank.to), { result: "nothing_to_move", use: blank.to });
});

test("userData move: an EMPTY new folder (Electron makes it before the app's code runs) is replaced by the old one", () => {
  const { from, to } = fresh();
  seed(from);
  mkdirSync(to);
  assert.deepEqual(moveOldUserData(from, to), { result: "moved", use: to });
  assert.equal(existsSync(from), false);
  assert.equal(readFileSync(path.join(to, "jev", "claude-key.bin"), "utf8"), "v10-encrypted");
});

test("userData move: both folders there with data -> touches neither and keeps using the old one (nothing lost)", () => {
  const { from, to } = fresh();
  seed(from);
  mkdirSync(to);
  writeFileSync(path.join(to, "opennotch.log"), "{}");
  assert.deepEqual(moveOldUserData(from, to), { result: "both_exist", use: from });
  assert.equal(existsSync(path.join(from, "jev", "claude-key.bin")), true);
});

test("userData move: a failed move keeps using the old folder", () => {
  const { from, to } = fresh();
  seed(from);
  const failing = { existsSync, renameSync: () => { throw Object.assign(new Error("busy"), { code: "EPERM" }); } };
  assert.deepEqual(moveOldUserData(from, to, failing), { result: "failed_EPERM", use: from });
  assert.equal(existsSync(path.join(from, "settings.json")), true);
});
